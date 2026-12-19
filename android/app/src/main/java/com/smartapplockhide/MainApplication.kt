package com.smartapplockhide

import android.app.Application

/**
 * VaultX is hosted by the native WebView in [MainActivity].  Keeping the
 * generated ReactApplication bootstrap here loaded React Native, Hermes and
 * SoLoader before the first frame even though no React view is ever mounted.
 * A plain Application removes that redundant cold-start and memory cost.
 */
class MainApplication : Application()
