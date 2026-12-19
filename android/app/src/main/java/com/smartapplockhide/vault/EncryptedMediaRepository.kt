package com.smartapplockhide.vault

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.provider.OpenableColumns
import android.util.Base64
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.ByteArrayOutputStream
import java.security.KeyStore
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

class EncryptedMediaRepository(private val context: Context) {
  data class Item(val id: String, val name: String, val mime: String, val size: Long, val createdAt: Long, val category: String)

  private val directory = File(context.filesDir, "encrypted_vault").apply { mkdirs() }
  private val preferences = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  fun importUris(uris: List<Uri>): List<Item> = uris.mapNotNull { uri ->
    runCatching {
      val resolver = context.contentResolver
      val name = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
        if (cursor.moveToFirst()) cursor.getString(0) else null
      } ?: "vault-${System.currentTimeMillis()}"
      val mime = resolver.getType(uri) ?: "application/octet-stream"
      val bytes = resolver.openInputStream(uri)?.use { it.readBytes() } ?: return@runCatching null
      importBytes(bytes, name, mime, "media")
    }.getOrNull()
  }

  fun importBytes(bytes: ByteArray, name: String, mime: String, category: String): Item {
    val id = UUID.randomUUID().toString()
    val encrypted = encrypt(bytes)
    File(directory, "$id.vx").writeBytes(encrypted)
    val item = Item(id, name, mime, bytes.size.toLong(), System.currentTimeMillis(), category)
    val items = list().toMutableList().apply { add(0, item) }
    save(items)
    return item
  }

  fun list(category: String? = null): List<Item> {
    val array = JSONArray(preferences.getString(KEY_ITEMS, "[]"))
    return (0 until array.length()).mapNotNull { index ->
      val value = array.optJSONObject(index) ?: return@mapNotNull null
      Item(
        value.optString("id"), value.optString("name"), value.optString("mime"),
        value.optLong("size"), value.optLong("createdAt"), value.optString("category", "media"),
      ).takeIf { it.id.isNotBlank() && File(directory, "${it.id}.vx").exists() && (category == null || it.category == category) }
    }
  }

  fun listJson(category: String? = null): String = JSONArray().apply {
    list(category).forEach { item -> put(JSONObject().apply {
      put("id", item.id); put("name", item.name); put("mime", item.mime)
      put("size", item.size); put("createdAt", item.createdAt); put("category", item.category)
    }) }
  }.toString()

  fun decryptToCache(id: String): Pair<File, String>? {
    val item = list().firstOrNull { it.id == id } ?: return null
    val source = File(directory, "$id.vx")
    val safeName = item.name.replace(Regex("[^A-Za-z0-9._-]"), "_")
    val output = File(File(context.cacheDir, "vault_exports").apply { mkdirs() }, "${id}_$safeName")
    output.writeBytes(decrypt(source.readBytes()))
    return output to item.mime
  }

  fun thumbnailDataUri(id: String): String = runCatching {
    val item = list().firstOrNull { it.id == id } ?: return@runCatching ""
    val bitmap = if (item.mime.startsWith("image/")) {
      val bytes = decrypt(File(directory, "$id.vx").readBytes())
      BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
    } else if (item.mime.startsWith("video/")) {
      val file = decryptToCache(id)?.first ?: return@runCatching ""
      MediaMetadataRetriever().run {
        try { setDataSource(file.absolutePath); getFrameAtTime(0) } finally { release() }
      }
    } else null
    bitmap ?: return@runCatching ""
    val width = 240
    val height = (bitmap.height * (width.toFloat() / bitmap.width)).toInt().coerceAtLeast(1)
    val scaled = Bitmap.createScaledBitmap(bitmap, width, height, true)
    val output = ByteArrayOutputStream()
    scaled.compress(Bitmap.CompressFormat.JPEG, 72, output)
    if (scaled !== bitmap) scaled.recycle()
    bitmap.recycle()
    "data:image/jpeg;base64,${Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP)}"
  }.getOrDefault("")

  fun delete(id: String): Boolean {
    File(directory, "$id.vx").delete()
    save(list().filterNot { it.id == id })
    return true
  }

  fun clear(category: String) {
    list(category).forEach { File(directory, "${it.id}.vx").delete() }
    save(list().filterNot { it.category == category })
  }

  fun prune(category: String, maxAgeDays: Int): Int {
    val cutoff = System.currentTimeMillis() - maxAgeDays.coerceAtLeast(1) * 86_400_000L
    val expired = list(category).filter { it.createdAt < cutoff }
    expired.forEach { File(directory, "${it.id}.vx").delete() }
    if (expired.isNotEmpty()) save(list().filterNot { item -> expired.any { it.id == item.id } })
    return expired.size
  }

  private fun encrypt(plain: ByteArray): ByteArray {
    val cipher = Cipher.getInstance(TRANSFORMATION)
    cipher.init(Cipher.ENCRYPT_MODE, key())
    return byteArrayOf(cipher.iv.size.toByte()) + cipher.iv + cipher.doFinal(plain)
  }

  private fun decrypt(payload: ByteArray): ByteArray {
    val ivSize = payload.first().toInt() and 0xff
    val iv = payload.copyOfRange(1, 1 + ivSize)
    val cipher = Cipher.getInstance(TRANSFORMATION)
    cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, iv))
    return cipher.doFinal(payload.copyOfRange(1 + ivSize, payload.size))
  }

  private fun key(): SecretKey {
    val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    (store.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
    return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
      init(KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
      generateKey()
    }
  }

  private fun save(items: List<Item>) {
    val array = JSONArray()
    items.forEach { item -> array.put(JSONObject().apply {
      put("id", item.id); put("name", item.name); put("mime", item.mime); put("size", item.size)
      put("createdAt", item.createdAt); put("category", item.category)
    }) }
    preferences.edit().putString(KEY_ITEMS, array.toString()).apply()
  }

  companion object {
    private const val PREFS = "vaultx_encrypted_media"
    private const val KEY_ITEMS = "items"
    private const val KEY_ALIAS = "vaultx_media_aes_gcm_v1"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"
  }
}
