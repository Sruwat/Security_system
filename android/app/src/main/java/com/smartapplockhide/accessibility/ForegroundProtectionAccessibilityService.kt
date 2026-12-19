package com.smartapplockhide.accessibility

import android.accessibilityservice.AccessibilityService
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.util.Log
import android.view.accessibility.AccessibilityEvent
import com.smartapplockhide.MainActivity
import com.smartapplockhide.security.NativeSessionRepository
import com.smartapplockhide.security.ProtectionMetadataRepository

class ForegroundProtectionAccessibilityService : AccessibilityService() {
  private lateinit var protectionMetadataRepository: ProtectionMetadataRepository
  private lateinit var nativeSessionRepository: NativeSessionRepository
  private var lastForegroundPackage: String? = null
  private var lastInterceptionPackage: String? = null
  private var lastInterceptionAt: Long = 0L
  private val foregroundHandler = Handler(Looper.getMainLooper())
  private val foregroundPoll = object : Runnable {
    override fun run() {
      runCatching { latestUsageForegroundPackage() }
        .getOrNull()
        ?.let(::handleForegroundPackage)
      foregroundHandler.postDelayed(this, USAGE_POLL_INTERVAL_MS)
    }
  }

  private val screenOffReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context?, intent: Intent?) {
      if (intent?.action == Intent.ACTION_SCREEN_OFF) {
        nativeSessionRepository.clear()
      }
    }
  }

  override fun onServiceConnected() {
    super.onServiceConnected()
    protectionMetadataRepository = ProtectionMetadataRepository(applicationContext)
    nativeSessionRepository = NativeSessionRepository(applicationContext)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      registerReceiver(screenOffReceiver, IntentFilter(Intent.ACTION_SCREEN_OFF), RECEIVER_NOT_EXPORTED)
    } else {
      @Suppress("DEPRECATION")
      registerReceiver(screenOffReceiver, IntentFilter(Intent.ACTION_SCREEN_OFF))
    }
    foregroundHandler.removeCallbacks(foregroundPoll)
    foregroundHandler.post(foregroundPoll)
  }

  override fun onAccessibilityEvent(event: AccessibilityEvent?) {
    if (event == null) {
      return
    }

    if (event.eventType != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED &&
      event.eventType != AccessibilityEvent.TYPE_WINDOWS_CHANGED &&
      event.eventType != AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED
    ) {
      return
    }

    // Some OEM builds (notably Realme/Oppo) emit TYPE_WINDOWS_CHANGED with a
    // null package after an app transition. Fall back to the active window so
    // foreground protection is not silently skipped.
    val packageName = event.packageName?.toString()?.takeIf { it.isNotBlank() }
      ?: rootInActiveWindow?.packageName?.toString()?.takeIf { it.isNotBlank() }
      ?: return
    handleForegroundPackage(packageName)
  }

  private fun handleForegroundPackage(packageName: String) {
    if (shouldIgnorePackage(packageName)) return

    handleImmediateRelockOnPackageChange(packageName)

    val protection = protectionMetadataRepository.readProtection(packageName)
      ?.takeIf { it.enabled && it.isLocked }
      ?: run {
        lastForegroundPackage = packageName
        return
      }

    if (nativeSessionRepository.isValidFor(packageName)) {
      lastForegroundPackage = packageName
      return
    }

    val now = System.currentTimeMillis()
    val pending = protectionMetadataRepository.getPendingAuthRequest()
    // Keep a single auth gate active until it explicitly succeeds or exits.
    // A short timeout lets the protected task surface underneath the gate and
    // caused a second AUTH_GATE intent, which could erase the WebView handoff
    // state and send a successful unlock back to the VaultX dashboard.
    if (pending?.packageName == packageName && now - pending.createdAt < PENDING_AUTH_STALE_MS) {
      lastForegroundPackage = packageName
      return
    }
    if (pending != null && now - pending.createdAt >= PENDING_AUTH_STALE_MS) {
      protectionMetadataRepository.clearPendingAuthRequest()
    }

    if (lastInterceptionPackage == packageName && now - lastInterceptionAt < 1200L) {
      lastForegroundPackage = packageName
      return
    }

    protectionMetadataRepository.setPendingAuthRequest(packageName)
    lastInterceptionPackage = packageName
    lastInterceptionAt = now
    lastForegroundPackage = packageName

    startActivity(
      Intent(this, MainActivity::class.java).apply {
        action = MainActivity.ACTION_AUTH_GATE
        putExtra(MainActivity.EXTRA_PENDING_PACKAGE_NAME, packageName)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
      },
    )
  }

  private fun latestUsageForegroundPackage(): String? {
    val usage = getSystemService(UsageStatsManager::class.java) ?: return null
    val now = System.currentTimeMillis()
    val events = usage.queryEvents(now - USAGE_LOOKBACK_MS, now)
    val event = UsageEvents.Event()
    var latestPackage: String? = null
    var latestAt = 0L
    while (events.hasNextEvent()) {
      events.getNextEvent(event)
      val foreground = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        event.eventType == UsageEvents.Event.ACTIVITY_RESUMED
      } else {
        @Suppress("DEPRECATION")
        event.eventType == UsageEvents.Event.MOVE_TO_FOREGROUND
      }
      if (foreground && event.timeStamp >= latestAt) {
        latestAt = event.timeStamp
        latestPackage = event.packageName
      }
    }
    return latestPackage
  }

  override fun onInterrupt() {
    // No-op.
  }

  override fun onDestroy() {
    foregroundHandler.removeCallbacks(foregroundPoll)
    runCatching {
      unregisterReceiver(screenOffReceiver)
    }
    super.onDestroy()
  }

  private fun handleImmediateRelockOnPackageChange(currentPackageName: String) {
    val session = nativeSessionRepository.read() ?: return
    if (!session.immediateRelock) {
      return
    }
    if (session.packageName != currentPackageName && lastForegroundPackage == session.packageName) {
      nativeSessionRepository.clear()
    }
  }

  private fun shouldIgnorePackage(packageName: String): Boolean {
    if (packageName == applicationContext.packageName) {
      return true
    }

    if (packageName == "com.android.systemui" || packageName == "android") {
      return true
    }

    if (packageName.startsWith("com.android.settings")) {
      return true
    }

    if (packageName.startsWith("com.google.android.permissioncontroller")) {
      return true
    }

    return false
  }

  companion object {
    private const val PENDING_AUTH_STALE_MS = 30_000L
    // Accessibility events are the primary detector. UsageEvents is only a
    // recovery path for OEMs that omit a window event; querying it every 350ms
    // with a five-second window kept a low-end phone busy and made the WebView
    // feel frozen while navigating. A lighter fallback still catches missed
    // transitions without competing with the app UI.
    private const val USAGE_POLL_INTERVAL_MS = 750L
    private const val USAGE_LOOKBACK_MS = 2_500L
  }
}
