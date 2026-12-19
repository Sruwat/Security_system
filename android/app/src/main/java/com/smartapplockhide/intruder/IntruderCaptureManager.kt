package com.smartapplockhide.intruder

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.ImageFormat
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CaptureRequest
import android.media.ImageReader
import android.os.Handler
import android.os.HandlerThread
import java.util.concurrent.atomic.AtomicBoolean
import com.smartapplockhide.vault.EncryptedMediaRepository

class IntruderCaptureManager(private val context: Context) {
  @SuppressLint("MissingPermission")
  fun capture(packageName: String, onComplete: (Boolean) -> Unit) {
    val cameraManager = context.getSystemService(CameraManager::class.java) ?: return onComplete(false)
    val cameraId = cameraManager.cameraIdList.firstOrNull { id ->
      cameraManager.getCameraCharacteristics(id).get(CameraCharacteristics.LENS_FACING) == CameraCharacteristics.LENS_FACING_FRONT
    } ?: cameraManager.cameraIdList.firstOrNull() ?: return onComplete(false)
    val thread = HandlerThread("VaultXIntruderCamera").apply { start() }
    val handler = Handler(thread.looper)
    val reader = ImageReader.newInstance(640, 480, ImageFormat.JPEG, 1)
    var camera: CameraDevice? = null
    val completed = AtomicBoolean(false)
    fun finish(success: Boolean) {
      if (!completed.compareAndSet(false, true)) return
      runCatching { camera?.close() }; runCatching { reader.close() }; thread.quitSafely(); onComplete(success)
    }
    handler.postDelayed({ finish(false) }, 8_000L)
    reader.setOnImageAvailableListener({ source ->
      val image = source.acquireLatestImage() ?: return@setOnImageAvailableListener
      val buffer = image.planes[0].buffer
      val bytes = ByteArray(buffer.remaining()).also { buffer.get(it) }
      image.close()
      val success = runCatching {
        EncryptedMediaRepository(context).importBytes(bytes, "intruder-${System.currentTimeMillis()}.jpg", "image/jpeg", "intruder")
      }.isSuccess
      finish(success)
    }, handler)
    cameraManager.openCamera(cameraId, object : CameraDevice.StateCallback() {
      override fun onOpened(device: CameraDevice) {
        camera = device
        device.createCaptureSession(listOf(reader.surface), object : CameraCaptureSession.StateCallback() {
          override fun onConfigured(session: CameraCaptureSession) {
            val request = device.createCaptureRequest(CameraDevice.TEMPLATE_STILL_CAPTURE).apply {
              addTarget(reader.surface)
              set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE)
            }.build()
            runCatching { session.capture(request, object : CameraCaptureSession.CaptureCallback() {}, handler) }
              .onFailure { finish(false) }
          }
          override fun onConfigureFailed(session: CameraCaptureSession) = finish(false)
        }, handler)
      }
      override fun onDisconnected(device: CameraDevice) = finish(false)
      override fun onError(device: CameraDevice, error: Int) = finish(false)
    }, handler)
  }
}
