package com.smartapplockhide

import android.annotation.SuppressLint
import android.Manifest
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.os.Build
import android.os.SystemClock
import android.util.Log
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.view.Gravity
import android.webkit.ConsoleMessage
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.fragment.app.FragmentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import com.smartapplockhide.intruder.IntruderCaptureManager
import com.smartapplockhide.launcher.LaunchCoordinator
import com.smartapplockhide.vault.EncryptedMediaRepository

class MainActivity : FragmentActivity() {
  private lateinit var vaultWebView: WebView
  private lateinit var launchCover: View
  private lateinit var nativeBridge: NativeVaultXBridge
  private var pendingIntruderPackage: String? = null
  private var isAuthGateLaunch: Boolean = false
  private var launchStartedAt: Long = 0L
  private var launchCoverDismissed: Boolean = false
  private var pageReady: Boolean = false

  private fun decoyMode(intent: android.content.Intent?): String? {
    intent?.getStringExtra(EXTRA_DECOY_MODE)?.lowercase()?.let { requested ->
      if (requested in setOf("calculator", "clock", "calendar", "dialer", "gallery")) return requested
    }
    // A HOME launch must always open the private launcher surface. The active
    // disguise alias is only a decoy when the user taps the app icon; treating
    // HOME as a decoy here prevented Smart Hide gestures from ever receiving
    // the global launcher touch stream.
    val isHomeIntent = intent?.action == android.content.Intent.ACTION_MAIN &&
      intent.categories?.contains(android.content.Intent.CATEGORY_HOME) == true
    if (isHomeIntent) return null
    val componentName = intent?.component?.className.orEmpty()
    val componentMode = when {
      componentName.endsWith(".CalculatorLauncherAlias") -> "calculator"
      componentName.endsWith(".ClockLauncherAlias") -> "clock"
      componentName.endsWith(".CalendarLauncherAlias") -> "calendar"
      componentName.endsWith(".DialerLauncherAlias") -> "dialer"
      componentName.endsWith(".GalleryLauncherAlias") -> "gallery"
      else -> null
    }
    if (componentMode != null) return componentMode
    // Some OEM launchers resolve an activity-alias to its target MainActivity
    // before delivery. In that case the enabled alias remains authoritative.
    val isLauncherOpen = intent?.action == android.content.Intent.ACTION_MAIN &&
      intent.categories?.contains(android.content.Intent.CATEGORY_LAUNCHER) == true
    if (isLauncherOpen) {
      return LaunchCoordinator(this).getLauncherState().activeDisguise.takeUnless { it == "default" }
    }
    return null
  }

  private val mediaPicker = registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
    val imported = EncryptedMediaRepository(this).importUris(uris)
    evaluateVaultScript("window.onNativeMediaChanged && window.onNativeMediaChanged(${imported.size})")
  }

  private val cameraPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
    val target = pendingIntruderPackage
    pendingIntruderPackage = null
    evaluateVaultScript("window.onNativeIntruderPermission && window.onNativeIntruderPermission(${if (granted) "true" else "false"})")
    if (granted && target != null) captureIntruder(target)
  }

  @SuppressLint("SetJavaScriptEnabled")
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    launchStartedAt = SystemClock.elapsedRealtime()
    isAuthGateLaunch = intent?.action == ACTION_AUTH_GATE

    window.setBackgroundDrawableResource(com.smartapplockhide.R.drawable.vaultx_launch_background)
    window.statusBarColor = Color.TRANSPARENT
    window.navigationBarColor = Color.TRANSPARENT
    enterImmersiveMode()

    // Start package metadata/icon warming before WebView construction. On
    // low-memory phones WebView initialization is the largest cold-start cost;
    // starting the independent launcher cache first lets the Home grid paint
    // as soon as the page shell becomes visible.
    nativeBridge = NativeVaultXBridge(this@MainActivity)

    vaultWebView = WebView(this).apply {
      layoutParams = ViewGroup.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.MATCH_PARENT,
      )
      // Keep the WebView opaque so OEM compositors do not produce a black surface.
      // Hardware rendering avoids software-layer tile exhaustion on large flows.
      setBackgroundColor(Color.rgb(248, 250, 252))
      alpha = 1f
      setLayerType(View.LAYER_TYPE_HARDWARE, null)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_BOUND, true)
      }
      webViewClient = object : WebViewClient() {
        override fun onPageFinished(view: WebView, url: String) {
          super.onPageFinished(view, url)
          pageReady = true
          Log.i(LOG_TAG, "Vault page loaded: $url")
          // AUTH_GATE can arrive while an existing WebView is being restored or
          // while a fresh page is still loading. Replaying the pending native
          // request here makes the lock screen deterministic on both paths.
          if (isAuthGateLaunch) {
            view.evaluateJavascript(
              "window.processNativeAuthGate && window.processNativeAuthGate()",
              null,
            )
          }
          dismissLaunchCoverWhenReady()
          if (BuildConfig.DEBUG) {
            view.evaluateJavascript(
              "(()=>{const a=document.querySelector('.screen.active');return JSON.stringify({ready:document.readyState,active:a&&a.id})})()",
            ) { result -> Log.d(LOG_TAG, "Vault DOM state: $result") }
          }
        }

        override fun onReceivedError(
          view: WebView,
          request: WebResourceRequest,
          error: WebResourceError,
        ) {
          super.onReceivedError(view, request, error)
          Log.e(LOG_TAG, "WebView error ${error.errorCode} at ${request.url}: ${error.description}")
        }
      }
      webChromeClient = object : WebChromeClient() {
        override fun onConsoleMessage(consoleMessage: ConsoleMessage): Boolean {
          if (BuildConfig.DEBUG) {
            Log.d(LOG_TAG, "JS ${consoleMessage.messageLevel()} ${consoleMessage.sourceId()}:${consoleMessage.lineNumber()} ${consoleMessage.message()}")
          }
          return true
        }
      }
      settings.javaScriptEnabled = true
      settings.domStorageEnabled = true
      settings.allowFileAccess = true
      settings.allowContentAccess = false
      settings.allowFileAccessFromFileURLs = false
      settings.allowUniversalAccessFromFileURLs = false
      settings.mediaPlaybackRequiresUserGesture = true
      settings.loadWithOverviewMode = true
      settings.useWideViewPort = true
      settings.textZoom = 100
      settings.defaultFontSize = 16
      settings.loadsImagesAutomatically = true
      setInitialScale(100)
      addJavascriptInterface(nativeBridge, "NativeVaultX")
      isVerticalScrollBarEnabled = false
      isHorizontalScrollBarEnabled = false
      overScrollMode = View.OVER_SCROLL_NEVER
    }

    val launcherMode = intent?.action == android.content.Intent.ACTION_MAIN &&
      intent.categories?.contains(android.content.Intent.CATEGORY_HOME) == true
    val decoy = decoyMode(intent)
    launchCover = if (launcherMode && decoy == null) {
      buildNativeLauncherShell()
    } else {
      TextView(this).apply {
        if (decoy == null) {
          setBackgroundResource(R.drawable.vaultx_launch_background)
        } else {
          setBackgroundColor(Color.rgb(244, 247, 246))
          text = decoy.replaceFirstChar { it.uppercase() }
          textSize = 32f
          setTextColor(Color.rgb(16, 36, 31))
          gravity = Gravity.CENTER
          typeface = android.graphics.Typeface.DEFAULT_BOLD
        }
      }
    }.apply {
      layoutParams = FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT)
    }
    setContentView(FrameLayout(this).apply {
      setBackgroundResource(R.drawable.vaultx_launch_background)
      addView(vaultWebView)
      addView(launchCover)
    })
    // Never hold the app on its opening artwork for more than 0.9 seconds.
    // Android's own launch window is shown before this activity, so this hard
    // deadline keeps the complete perceived splash comfortably below 2 seconds.
    // The root frame and WebView use matching opaque backgrounds, preventing a
    // white/black flash even when a slow OEM WebView finishes after the cover.
    launchCover.postDelayed({
      // Never expose an empty WebView while the OEM is still starting its
      // renderer. The cover is dismissed by onPageFinished instead.
      if (pageReady) hideLaunchCover()
    }, MAX_LAUNCH_COVER_MS)
    loadVault(intent)
  }

  private fun dismissLaunchCoverWhenReady() {
    if (launchCoverDismissed || !::launchCover.isInitialized) return
    val minimumVisibleMs = if (isAuthGateLaunch || decoyMode(intent) != null) 0L else MIN_LAUNCH_COVER_MS
    val elapsedMs = SystemClock.elapsedRealtime() - launchStartedAt
    launchCover.postDelayed({ hideLaunchCover() }, (minimumVisibleMs - elapsedMs).coerceAtLeast(0L))
  }

  private fun hideLaunchCover() {
    if (launchCoverDismissed || !::launchCover.isInitialized || !pageReady) return
    launchCoverDismissed = true
    launchCover.animate().alpha(0f).setDuration(100L).withEndAction {
      launchCover.visibility = View.GONE
    }.start()
  }

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus) {
      enterImmersiveMode()
      // Returning from Android's Home-role picker must immediately update the
      // Smart Hide screen. Without this callback the WebView kept the stale
      // “Home required” state until the screen was recreated.
      if (::vaultWebView.isInitialized) {
        evaluateVaultScript("window.onNativeResume && window.onNativeResume()")
      }
    }
  }

  private fun enterImmersiveMode() {
    window.decorView.systemUiVisibility =
      View.SYSTEM_UI_FLAG_FULLSCREEN or
        View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or
        View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or
        View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or
        View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION or
        View.SYSTEM_UI_FLAG_LAYOUT_STABLE
  }

  private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

  private fun buildNativeLauncherShell(): View {
    val dark = (resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) ==
      android.content.res.Configuration.UI_MODE_NIGHT_YES
    val background = if (dark) Color.rgb(15, 23, 30) else Color.rgb(248, 250, 252)
    val primary = if (dark) Color.rgb(235, 244, 248) else Color.rgb(16, 42, 56)
    val muted = if (dark) Color.rgb(156, 174, 184) else Color.rgb(115, 139, 145)
    val accent = if (dark) Color.rgb(91, 214, 184) else Color.rgb(15, 137, 118)
    val root = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(dp(24), dp(34), dp(24), dp(24))
      setBackgroundColor(background)
      isClickable = true
      isFocusable = true
    }
    val header = LinearLayout(this).apply {
      gravity = Gravity.CENTER_VERTICAL
      orientation = LinearLayout.HORIZONTAL
    }
    val brand = TextView(this).apply {
      text = "●  VaultX Home"
      textSize = 26f
      setTextColor(primary)
      typeface = android.graphics.Typeface.DEFAULT_BOLD
    }
    val state = TextView(this).apply {
      text = "Loading"
      textSize = 14f
      setTextColor(accent)
      gravity = Gravity.CENTER
      setPadding(dp(14), dp(8), dp(14), dp(8))
      setBackground(android.graphics.drawable.GradientDrawable().apply {
        setColor(if (dark) Color.rgb(23, 62, 61) else Color.rgb(229, 246, 241))
        cornerRadius = dp(20).toFloat()
      })
    }
    header.addView(brand, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
    header.addView(state)
    root.addView(header)
    val title = TextView(this).apply {
      text = "Your private launcher"
      textSize = 25f
      setTextColor(primary)
      typeface = android.graphics.Typeface.DEFAULT_BOLD
      setPadding(0, dp(38), 0, dp(4))
    }
    root.addView(title)
    val subtitle = TextView(this).apply {
      text = "Hidden apps are removed from this Home screen."
      textSize = 16f
      setTextColor(muted)
    }
    root.addView(subtitle)
    val search = TextView(this).apply {
      text = "⌕  Search apps"
      textSize = 17f
      setTextColor(muted)
      gravity = Gravity.CENTER_VERTICAL
      setPadding(dp(18), 0, dp(18), 0)
      setBackground(android.graphics.drawable.GradientDrawable().apply {
        setColor(if (dark) Color.rgb(27, 38, 46) else Color.WHITE)
        setStroke(dp(1), if (dark) Color.rgb(67, 91, 101) else Color.rgb(197, 221, 231))
        cornerRadius = dp(24).toFloat()
      })
    }
    val searchParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(64))
    searchParams.topMargin = dp(22)
    root.addView(search, searchParams)
    val grid = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(0, dp(26), 0, 0)
    }
    val columns = when {
      resources.configuration.screenWidthDp >= 600 -> 6
      resources.configuration.screenWidthDp >= 420 -> 5
      else -> 4
    }
    repeat(3) {
      val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
      repeat(columns) {
        val tile = TextView(this).apply {
          text = "•\n      Loading"
          textSize = 14f
          gravity = Gravity.CENTER
          setTextColor(muted)
          setBackground(android.graphics.drawable.GradientDrawable().apply {
            setColor(if (dark) Color.rgb(24, 35, 43) else Color.WHITE)
            cornerRadius = dp(18).toFloat()
          })
        }
        val tileParams = LinearLayout.LayoutParams(0, dp(118), 1f)
        tileParams.setMargins(dp(4), dp(4), dp(4), dp(4))
        row.addView(tile, tileParams)
      }
      grid.addView(row)
    }
    root.addView(grid)
    val status = TextView(this).apply {
      text = "Preparing your installed apps…"
      textSize = 14f
      setTextColor(muted)
      gravity = Gravity.CENTER
      setPadding(0, dp(18), 0, 0)
    }
    root.addView(status)
    return root
  }

  override fun onNewIntent(intent: android.content.Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    if (::vaultWebView.isInitialized) {
      val pendingPackage = intent
        .takeIf { it.action == ACTION_AUTH_GATE }
        ?.getStringExtra(EXTRA_PENDING_PACKAGE_NAME)
        .orEmpty()
      if (pendingPackage.isNotBlank()) {
        isAuthGateLaunch = true
        // The already-loaded WebView can open the native auth gate immediately.
        // Reloading the full app here caused a multi-second onboarding flash.
        vaultWebView.evaluateJavascript(
          "window.processNativeAuthGate && window.processNativeAuthGate()",
          null,
        )
      } else {
        loadVault(intent)
      }
    }
  }

  private fun loadVault(intent: android.content.Intent?) {
    pageReady = false
    if (::launchCover.isInitialized) {
      launchCoverDismissed = false
      launchCover.alpha = 1f
      launchCover.visibility = View.VISIBLE
    }
    isAuthGateLaunch = intent?.action == ACTION_AUTH_GATE
    val pendingPackage = intent
      ?.takeIf { it.action == ACTION_AUTH_GATE }
      ?.getStringExtra(EXTRA_PENDING_PACKAGE_NAME)
      .orEmpty()
    val launcherMode = intent?.action == android.content.Intent.ACTION_MAIN &&
      intent.categories?.contains(android.content.Intent.CATEGORY_HOME) == true
    val decoy = decoyMode(intent)
    val suffix = if (launcherMode) {
      "?launcher=1"
    } else if (decoy != null) {
      "?decoy=${Uri.encode(decoy)}"
    } else if (pendingPackage.isBlank()) {
      ""
    } else {
      "?authPackage=${Uri.encode(pendingPackage)}"
    }
    vaultWebView.loadUrl("file:///android_asset/vaultx/index.html$suffix")
  }

  fun evaluateVaultScript(script: String) {
    if (!::vaultWebView.isInitialized) {
      return
    }
    vaultWebView.post {
      vaultWebView.evaluateJavascript(script, null)
    }
  }

  fun chooseVaultMedia() {
    runOnUiThread { mediaPicker.launch(arrayOf("image/*", "video/*")) }
  }

  fun requestIntruderCapture(packageName: String) {
    runOnUiThread {
      if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
        captureIntruder(packageName)
      }
    }
  }

  fun requestIntruderPermission() {
    runOnUiThread {
      if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
        pendingIntruderPackage = null
        cameraPermission.launch(Manifest.permission.CAMERA)
      } else {
        evaluateVaultScript("window.onNativeIntruderPermission && window.onNativeIntruderPermission(true)")
      }
    }
  }

  private fun captureIntruder(packageName: String) {
    IntruderCaptureManager(applicationContext).capture(packageName) { success ->
      evaluateVaultScript("window.onNativeIntruderCaptured && window.onNativeIntruderCaptured(${if (success) "true" else "false"})")
    }
  }

  @Deprecated("Deprecated in Java")
  override fun onBackPressed() {
    if (::vaultWebView.isInitialized && pageReady) {
      // The app keeps its own in-page history. Let it consume Back first so
      // settings/flows return instantly without WebView document navigation.
      vaultWebView.evaluateJavascript(
        "window.handleNativeBack ? window.handleNativeBack() : false",
      ) { handled ->
        if (handled != "true") {
          moveTaskToBack(true)
        }
      }
      return
    }
    moveTaskToBack(true)
  }

  override fun onDestroy() {
    if (::vaultWebView.isInitialized) {
      vaultWebView.destroy()
    }
    super.onDestroy()
  }

  companion object {
    private const val LOG_TAG = "VaultXWebView"
    private const val MIN_LAUNCH_COVER_MS = 100L
    private const val MAX_LAUNCH_COVER_MS = 900L
    const val ACTION_AUTH_GATE = "com.smartapplockhide.action.AUTH_GATE"
    const val EXTRA_PENDING_PACKAGE_NAME = "pendingPackageName"
  }
}
    private const val EXTRA_DECOY_MODE = "com.smartapplockhide.extra.DECOY_MODE"
