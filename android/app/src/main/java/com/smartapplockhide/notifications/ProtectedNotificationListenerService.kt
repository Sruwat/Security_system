package com.smartapplockhide.notifications

import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import com.smartapplockhide.security.ProtectionMetadataRepository

class ProtectedNotificationListenerService : NotificationListenerService() {
  private val protectionRepository by lazy { ProtectionMetadataRepository(applicationContext) }

  override fun onNotificationPosted(sbn: StatusBarNotification?) {
    val notification = sbn ?: return
    if (!privacyPreferences().getBoolean(KEY_HIDE_PROTECTED_NOTIFICATIONS, false)) {
      return
    }

    val protection = protectionRepository.readProtection(notification.packageName)
      ?.takeIf { it.enabled && it.isLocked }
      ?: return

    cancelNotification(notification.key)
  }

  override fun onListenerConnected() {
    super.onListenerConnected()
    removeExistingProtectedNotifications()
  }

  private fun removeExistingProtectedNotifications() {
    if (!privacyPreferences().getBoolean(KEY_HIDE_PROTECTED_NOTIFICATIONS, false)) return
    activeNotifications.orEmpty().forEach { notification ->
      val protected = protectionRepository.readProtection(notification.packageName)
        ?.let { it.enabled && it.isLocked } == true
      if (protected) cancelNotification(notification.key)
    }
  }

  private fun privacyPreferences() =
    applicationContext.getSharedPreferences(PREFS_NAME, MODE_PRIVATE)

  companion object {
    const val PREFS_NAME = "vaultx_advanced_privacy"
    const val KEY_HIDE_PROTECTED_NOTIFICATIONS = "hide_protected_notifications"
  }
}
