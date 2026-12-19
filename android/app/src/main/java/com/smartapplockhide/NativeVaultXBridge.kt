package com.smartapplockhide

import android.app.AppOpsManager
import android.accessibilityservice.AccessibilityServiceInfo
import android.content.Context
import android.content.Intent
import android.content.ComponentName
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.drawable.BitmapDrawable
import android.graphics.drawable.Drawable
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import android.util.Base64
import android.util.Log
import android.webkit.JavascriptInterface
import android.view.accessibility.AccessibilityManager
import androidx.core.content.FileProvider
import androidx.core.content.ContextCompat
import com.smartapplockhide.accessibility.ForegroundProtectionAccessibilityService
import com.smartapplockhide.biometric.BiometricAuthenticator
import com.smartapplockhide.device.DeviceCapabilityProvider
import com.smartapplockhide.launcher.LaunchCoordinator
import com.smartapplockhide.notifications.ProtectedNotificationListenerService
import com.smartapplockhide.security.NativeSessionRepository
import com.smartapplockhide.security.ProtectionMetadataRepository
import com.smartapplockhide.security.SecurityRepository
import com.smartapplockhide.vault.EncryptedMediaRepository
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executors
import java.io.ByteArrayOutputStream

class NativeVaultXBridge(private val activity: MainActivity) {
  @Volatile private var launchableAppsCache: String? = null
  private val appCacheExecutor = Executors.newSingleThreadExecutor()
  private val context: Context = activity.applicationContext
  private val protectionRepository = ProtectionMetadataRepository(context)
  private val securityRepository = SecurityRepository(context)
  private val sessionRepository = NativeSessionRepository(context)
  private val launchCoordinator = LaunchCoordinator(context)
  private val biometricAuthenticator = BiometricAuthenticator(context)
  private val encryptedMediaRepository = EncryptedMediaRepository(context)
  private val sensorManager = context.getSystemService(SensorManager::class.java)
  private var shakeListener: SensorEventListener? = null
  private var lastShakeAt: Long = 0L
  private var shakeWindowStartedAt: Long = 0L
  private var lastShakeImpulseAt: Long = 0L
  private var shakeImpulseCount: Int = 0

  init {
    // Start only after every repository used by the worker has been fully
    // initialized. This avoids a cold-launch race on slower ART/OEM builds.
    appCacheExecutor.execute {
      runCatching {
        // Publish labels/package names first so the launcher is usable while
        // OEM icon rasterization happens in the background.
        val metadata = buildLaunchableAppsJson(includeIcons = false)
        launchableAppsCache = metadata
        Log.d("VaultXApps", "metadata cache ready (${JSONArray(metadata).length()} apps)")
        val withIcons = buildLaunchableAppsJson(includeIcons = true)
        launchableAppsCache = withIcons
        Log.d("VaultXApps", "icon cache ready (${JSONArray(withIcons).length()} apps)")
      }.onFailure { error ->
        Log.e("VaultXApps", "launcher app cache failed", error)
      }
    }
  }

  @JavascriptInterface
  fun syncVault(vaultJson: String): Boolean {
    return runCatching {
      val protections = mutableListOf<ProtectionMetadataRepository.ProtectionMetadata>()
      val items = JSONArray(vaultJson)
      for (index in 0 until items.length()) {
        val item = items.optJSONObject(index) ?: continue
        val packageName = item.optString("packageName").takeIf { it.isNotBlank() } ?: continue
        val secret = item.optString("secret").takeIf { it.isNotBlank() } ?: "0000"
        val lockType = item.optString("lockType").takeIf { it.isNotBlank() } ?: "pin"
        val credentialRef = credentialRef(packageName)

        securityRepository.createCredential(credentialRef, lockType, secret)
        protections += ProtectionMetadataRepository.ProtectionMetadata(
          packageName = packageName,
          isHidden = item.optString("protection") == "app-hide" || item.optString("disguise").isNotBlank(),
          isLocked = true,
          credentialRef = credentialRef,
          lockType = lockType,
          autoLockTimeoutSeconds = item.optInt("autoLockSeconds", 30),
          enabled = true,
          updatedAt = System.currentTimeMillis(),
        )
      }
      protectionRepository.replaceAll(protections)
      true
    }.getOrDefault(false)
  }

  @JavascriptInterface
  fun getLaunchableApps(): String {
    // Javascript bridge calls run on the WebView thread. Never enumerate and
    // rasterize every installed icon synchronously here: on low-end OEMs that
    // blocked the first launcher frame for several seconds. The background
    // cache is filled at bridge creation; the WebView retries while it is warm.
    return launchableAppsCache ?: "[]"
  }

  private fun buildLaunchableAppsJson(includeIcons: Boolean): String {
    return runCatching {
      val intent = Intent(Intent.ACTION_MAIN).apply {
        addCategory(Intent.CATEGORY_LAUNCHER)
      }
      val hiddenPackages = protectionRepository.list()
        .filter { it.isHidden }
        .map { it.packageName }
        .toSet()
      val apps = context.packageManager.queryIntentActivities(intent, PackageManager.MATCH_DEFAULT_ONLY)
        .mapNotNull { resolveInfo ->
          val activityInfo = resolveInfo.activityInfo ?: return@mapNotNull null
          val packageName = activityInfo.packageName
          if (packageName == context.packageName) return@mapNotNull null
          val label = resolveInfo.loadLabel(context.packageManager)?.toString()
            ?.trim()
            ?.takeIf { it.isNotBlank() }
            ?: packageName
          val isSystemApp = activityInfo.applicationInfo.flags and ApplicationInfo.FLAG_SYSTEM != 0
          val iconUri = if (includeIcons) runCatching {
            context.packageManager.getApplicationIcon(packageName)?.let(::drawableToDataUri)
          }.getOrNull().orEmpty() else ""
          JSONObject().apply {
            put("packageName", packageName)
            put("label", label)
            put("iconUri", iconUri)
            put("systemApp", isSystemApp)
            put("hidden", packageName in hiddenPackages)
          }
        }
        .distinctBy { it.optString("packageName") }
        .sortedBy { it.optString("label").lowercase() }

      JSONArray().apply {
        apps.forEach(::put)
      }.toString()
    }.getOrDefault("[]")
  }

  @JavascriptInterface
  fun getSystemTheme(): String {
    val night = activity.resources.configuration.uiMode and
      android.content.res.Configuration.UI_MODE_NIGHT_MASK
    return if (night == android.content.res.Configuration.UI_MODE_NIGHT_YES) "dark" else "light"
  }

  @JavascriptInterface
  fun getAppIconUri(packageName: String): String = runCatching {
    context.packageManager.getApplicationIcon(packageName).let(::drawableToDataUri)
  }.getOrDefault("")

  @JavascriptInterface
  fun launchPackage(packageName: String): Boolean = runCatching {
    launchCoordinator.launchApp(packageName)
    true
  }.getOrDefault(false)

  @JavascriptInterface
  fun importVaultMedia(): Boolean = runCatching {
    activity.chooseVaultMedia()
    true
  }.getOrDefault(false)

  @JavascriptInterface
  fun listVaultMedia(): String = runCatching {
    encryptedMediaRepository.listJson("media")
  }.getOrDefault("[]")

  @JavascriptInterface
  fun getVaultThumbnail(id: String): String = encryptedMediaRepository.thumbnailDataUri(id)

  @JavascriptInterface
  fun listIntruderCaptures(): String = runCatching {
    encryptedMediaRepository.listJson("intruder")
  }.getOrDefault("[]")

  @JavascriptInterface
  fun openVaultMedia(id: String): Boolean = runCatching {
    val (file, mime) = encryptedMediaRepository.decryptToCache(id) ?: return@runCatching false
    val uri = FileProvider.getUriForFile(context, "${context.packageName}.vaultfiles", file)
    activity.startActivity(Intent(Intent.ACTION_VIEW).apply {
      setDataAndType(uri, mime)
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    })
    true
  }.getOrDefault(false)

  @JavascriptInterface
  fun deleteVaultMedia(id: String): Boolean = runCatching {
    encryptedMediaRepository.delete(id)
  }.getOrDefault(false)

  @JavascriptInterface
  fun clearIntruderCaptures(): Boolean = runCatching {
    encryptedMediaRepository.clear("intruder")
    true
  }.getOrDefault(false)

  @JavascriptInterface
  fun pruneIntruderCaptures(days: Int): Int = runCatching {
    encryptedMediaRepository.prune("intruder", days.coerceIn(1, 365))
  }.getOrDefault(0)

  @JavascriptInterface
  fun recordFailedUnlock(packageName: String): Boolean = runCatching {
    activity.requestIntruderCapture(packageName.ifBlank { "vault" })
    true
  }.getOrDefault(false)

  @JavascriptInterface
  fun requestIntruderPermission(): Boolean = runCatching {
    activity.requestIntruderPermission()
    true
  }.getOrDefault(false)

  @JavascriptInterface
  fun verifyCredential(packageName: String, value: String): Boolean {
    if (packageName.isBlank() || value.isBlank()) {
      return false
    }
    return runCatching {
      securityRepository.verifyCredential(credentialRef(packageName), value)
    }.getOrDefault(false)
  }

  @JavascriptInterface
  fun unlockAndLaunch(packageName: String, autoLockSeconds: Int): Boolean {
    if (packageName.isBlank()) {
      return false
    }
    return runCatching {
      val now = System.currentTimeMillis()
      val seconds = autoLockSeconds.coerceAtLeast(0)
      val expiresAt = if (seconds == 0) Long.MAX_VALUE else now + seconds * 1000L
      sessionRepository.persist(
        packageName = packageName,
        unlockedAt = now,
        expiresAt = expiresAt,
        immediateRelock = seconds == 0,
      )
      protectionRepository.clearPendingAuthRequest()
      launchCoordinator.launchApp(packageName)
      // Keep the WebView task warm behind the protected app. Recreating this
      // activity on every interception takes several seconds on low-memory OEM
      // devices and exposes a blank WebView. Moving the task to the back keeps
      // Back navigation on the target task while allowing the next AUTH_GATE
      // intent to reuse the already-rendered lock screen instantly.
      activity.runOnUiThread {
        activity.window.decorView.postDelayed({ activity.moveTaskToBack(true) }, 300L)
      }
      true
    }.getOrDefault(false)

  @JavascriptInterface
  fun openDialer(number: String): Boolean = runCatching {
    activity.startActivity(Intent(Intent.ACTION_DIAL, Uri.parse("tel:${Uri.encode(number)}")))
    true
  }.getOrDefault(false)
  }

  @JavascriptInterface
  fun authenticateBiometric(): Boolean {
    return runCatching {
      activity.runOnUiThread {
        biometricAuthenticator.authenticate(
          activity = activity,
          onSuccess = { emitBiometricResult("success") },
          onFailure = { emitBiometricResult("fail") },
          onUnavailable = { emitBiometricResult("unavailable") },
        )
      }
      true
    }.getOrDefault(false)
  }

  @JavascriptInterface
  fun getPendingAuthPackage(): String {
    return protectionRepository.getPendingAuthRequest()?.packageName.orEmpty()
  }

  @JavascriptInterface
  fun exitToHome(): Boolean {
    return runCatching {
      protectionRepository.clearPendingAuthRequest()
      activity.runOnUiThread {
        // Always resolve the real HOME intent. Moving this task back alone can
        // reveal the last disguise activity (for example Calculator) instead
        // of the launcher surface, so Smart Hide setup never reaches the
        // empty Home area. MainActivity is singleTask and will receive this
        // intent through onNewIntent(), where the native launcher shell is
        // loaded without recreating the activity.
        val homeIntent = Intent(Intent.ACTION_MAIN).apply {
          addCategory(Intent.CATEGORY_HOME)
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        }
        activity.startActivity(homeIntent)
      }
      true
    }.getOrDefault(false)
  }

  @JavascriptInterface
  fun setLauncherDisguise(disguiseType: String): Boolean {
    return runCatching {
      launchCoordinator.setLauncherDisguise(disguiseType.lowercase())
      true
    }.getOrDefault(false)
  }

  @JavascriptInterface
  fun openSystemSetting(action: String): Boolean {
    return runCatching {
      val intent = when (action) {
        "usage_access" -> Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS)
        "accessibility" -> Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)
        "notification_access" -> Intent("android.settings.ACTION_NOTIFICATION_LISTENER_SETTINGS")
        "battery_optimization" -> {
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
          } else {
            Intent(Settings.ACTION_SETTINGS)
          }
        }
        "home" -> Intent(Settings.ACTION_HOME_SETTINGS)
        else -> Intent(Settings.ACTION_SETTINGS)
      }
      intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      context.startActivity(intent)
      true
    }.getOrDefault(false)
  }

  @JavascriptInterface
  fun getProtectionStatus(): String {
    val root = JSONObject()
    root.put("pendingPackage", getPendingAuthPackage())
    root.put("launcherDefault", launchCoordinator.getLauncherState().isDefaultLauncher)
    root.put("usageAccess", hasUsageAccess())
    root.put("accessibilityEnabled", isAccessibilityEnabled())
    root.put("batteryOptimizationIgnored", isIgnoringBatteryOptimizations())
    root.put("notificationAccess", isNotificationAccessEnabled())
    root.put("cameraPermission", ContextCompat.checkSelfPermission(context, android.Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED)
    root.put("biometricAvailable", DeviceCapabilityProvider(context).getCapabilities().biometricsAvailable)
    root.put("protectedCount", protectionRepository.list().size)
    return root.toString()
  }

  @JavascriptInterface
  fun getPendingAuthLockType(): String {
    return runCatching {
      val packageName = getPendingAuthPackage()
      if (packageName.isBlank()) return@runCatching "pin"
      protectionRepository.readProtection(packageName)?.lockType?.lowercase() ?: "pin"
    }.getOrDefault("pin")
  }

  @JavascriptInterface
  fun repairPendingCredential(value: String): Boolean {
    return runCatching {
      if (value.isBlank()) return@runCatching false
      val packageName = getPendingAuthPackage()
      val protection = protectionRepository.readProtection(packageName) ?: return@runCatching false
      securityRepository.createCredential(protection.credentialRef, protection.lockType, value)
      true
    }.getOrDefault(false)
  }

  @JavascriptInterface
  fun setAdvancedPreferences(preferencesJson: String): Boolean {
    return runCatching {
      val preferences = JSONObject(preferencesJson)
      context.getSharedPreferences(ProtectedNotificationListenerService.PREFS_NAME, Context.MODE_PRIVATE)
        .edit()
        .putBoolean(
          ProtectedNotificationListenerService.KEY_HIDE_PROTECTED_NOTIFICATIONS,
          preferences.optBoolean("hideProtectedNotifications", false),
        )
        .apply()
      if (preferences.optBoolean("hideProtectedNotifications", false)) {
        android.service.notification.NotificationListenerService.requestRebind(
          ComponentName(context, ProtectedNotificationListenerService::class.java),
        )
      }
      true
    }.getOrDefault(false)
  }

  @JavascriptInterface
  fun requestLauncherSelection(): Boolean {
    return runCatching {
      launchCoordinator.requestLauncherSelection()
      true
    }.getOrDefault(false)
  }

  @JavascriptInterface
  fun startShakeMonitoring(): Boolean {
    return runCatching {
      if (shakeListener != null) {
        return@runCatching true
      }
      val accelerometer = sensorManager?.getDefaultSensor(Sensor.TYPE_ACCELEROMETER)
        ?: return@runCatching false

      shakeListener = object : SensorEventListener {
        override fun onSensorChanged(event: SensorEvent?) {
          val values = event?.values ?: return
          val x = values.getOrNull(0) ?: return
          val y = values.getOrNull(1) ?: return
          val z = values.getOrNull(2) ?: return
          val gX = x / SensorManager.GRAVITY_EARTH
          val gY = y / SensorManager.GRAVITY_EARTH
          val gZ = z / SensorManager.GRAVITY_EARTH
          val force = kotlin.math.sqrt(gX * gX + gY * gY + gZ * gZ)
          val now = System.currentTimeMillis()
          val impulse = kotlin.math.abs(force - 1f)
          if (now - lastShakeAt < SHAKE_COOLDOWN_MS || impulse < SHAKE_IMPULSE_THRESHOLD_G) {
            return
          }

          // A genuine hand shake produces repeated acceleration impulses. A
          // single bump/drop must not hide the app accidentally.
          if (shakeWindowStartedAt == 0L || now - shakeWindowStartedAt > SHAKE_WINDOW_MS) {
            shakeWindowStartedAt = now
            shakeImpulseCount = 0
          }
          if (now - lastShakeImpulseAt < MIN_IMPULSE_GAP_MS) return
          lastShakeImpulseAt = now
          shakeImpulseCount += 1
          activity.evaluateVaultScript("window.onNativeShakeProgress && window.onNativeShakeProgress($shakeImpulseCount, $REQUIRED_SHAKE_IMPULSES)")
          if (shakeImpulseCount < REQUIRED_SHAKE_IMPULSES) return

          lastShakeAt = now
          shakeWindowStartedAt = 0L
          lastShakeImpulseAt = 0L
          shakeImpulseCount = 0
          activity.evaluateVaultScript("window.onNativeShakeDetected && window.onNativeShakeDetected()")
        }

        override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) = Unit
      }

      val registered = sensorManager.registerListener(shakeListener, accelerometer, SensorManager.SENSOR_DELAY_GAME)
      if (!registered) shakeListener = null
      registered
    }.getOrDefault(false)
  }

  @JavascriptInterface
  fun stopShakeMonitoring(): Boolean {
    return runCatching {
      shakeListener?.let { sensorManager?.unregisterListener(it) }
      shakeListener = null
      shakeWindowStartedAt = 0L
      lastShakeImpulseAt = 0L
      shakeImpulseCount = 0
      true
    }.getOrDefault(false)
  }

  @JavascriptInterface
  fun hideVaultXNow(): Boolean {
    return runCatching {
      activity.runOnUiThread { activity.moveTaskToBack(true) }
      true
    }.getOrDefault(false)
  }

  private fun credentialRef(packageName: String): String = "vaultx_$packageName"

  private fun emitBiometricResult(result: String) {
    activity.evaluateVaultScript("window.onNativeBiometricResult && window.onNativeBiometricResult('$result')")
  }

  private fun hasUsageAccess(): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.LOLLIPOP) {
      return true
    }
    val appOpsManager = context.getSystemService(AppOpsManager::class.java) ?: return false
    val mode = appOpsManager.unsafeCheckOpNoThrow(
      AppOpsManager.OPSTR_GET_USAGE_STATS,
      android.os.Process.myUid(),
      context.packageName,
    )
    return mode == AppOpsManager.MODE_ALLOWED
  }

  private fun isAccessibilityEnabled(): Boolean {
    val manager = context.getSystemService(AccessibilityManager::class.java)
    val reportedByManager = manager?.getEnabledAccessibilityServiceList(AccessibilityServiceInfo.FEEDBACK_ALL_MASK)?.any { info ->
      val service = info.resolveInfo?.serviceInfo ?: return@any false
      service.packageName == context.packageName &&
        service.name.endsWith(ForegroundProtectionAccessibilityService::class.java.simpleName)
    } == true
    if (reportedByManager) return true

    // Some OEM builds bind the service but return a stale/filtered manager list.
    // The secure setting is the authoritative fallback used by Android Settings.
    val enabledServices = Settings.Secure.getString(
      context.contentResolver,
      Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES,
    ).orEmpty()
    return enabledServices.contains(context.packageName, ignoreCase = true) &&
      enabledServices.contains(ForegroundProtectionAccessibilityService::class.java.simpleName, ignoreCase = true)
  }

  private fun isIgnoringBatteryOptimizations(): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
      return true
    }
    val powerManager = context.getSystemService(PowerManager::class.java) ?: return false
    return powerManager.isIgnoringBatteryOptimizations(context.packageName)
  }

  private fun isNotificationAccessEnabled(): Boolean {
    val enabledListeners = Settings.Secure.getString(
      context.contentResolver,
      "enabled_notification_listeners",
    ).orEmpty()
    return enabledListeners.contains(context.packageName, ignoreCase = true)
  }

  private fun drawableToDataUri(drawable: Drawable): String {
    val sourceBitmap = when (drawable) {
      is BitmapDrawable -> drawable.bitmap
      else -> {
        val width = if (drawable.intrinsicWidth > 0) drawable.intrinsicWidth else 96
        val height = if (drawable.intrinsicHeight > 0) drawable.intrinsicHeight else 96
        Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888).also { bitmap ->
          val canvas = Canvas(bitmap)
          drawable.setBounds(0, 0, canvas.width, canvas.height)
          drawable.draw(canvas)
        }
      }
    }
    val scale = minOf(1f, 96f / maxOf(sourceBitmap.width, sourceBitmap.height).toFloat())
    val bitmap = if (scale < 1f) {
      Bitmap.createScaledBitmap(
        sourceBitmap,
        (sourceBitmap.width * scale).toInt().coerceAtLeast(1),
        (sourceBitmap.height * scale).toInt().coerceAtLeast(1),
        true,
      )
    } else sourceBitmap
    val output = ByteArrayOutputStream()
    bitmap.compress(Bitmap.CompressFormat.PNG, 92, output)
    return "data:image/png;base64,${Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP)}"
  }

  companion object {
    private const val SHAKE_IMPULSE_THRESHOLD_G = 0.72f
    private const val REQUIRED_SHAKE_IMPULSES = 2
    private const val MIN_IMPULSE_GAP_MS = 90L
    private const val SHAKE_WINDOW_MS = 900L
    private const val SHAKE_COOLDOWN_MS = 1800L
  }
}
