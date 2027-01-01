package expo.modules.apkdownload

import android.app.DownloadManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.Looper
import android.util.Log

// Keeps the update's progress notification, and its Android 16 status bar
// chip, moving while other apps are open. Android pauses the app's JavaScript
// and then freezes its process soon after it leaves the screen, so without a
// foreground service the numbers would stop exactly when they are needed.
//
// DownloadManager still does the transfer. This only watches it, so the
// download carries on if the service is stopped or the notification is swiped
// away, and the app picks it up the next time it opens.
class ApkProgressService : Service() {
  private val main = Handler(Looper.getMainLooper())
  private val worker = HandlerThread("apk-progress").apply { start() }
  private val reader by lazy { Handler(worker.looper) }

  private var id = NO_ID
  private var version = ""
  private var expectedSize = 0L
  private var shown: ProgressView? = null
  private var lastStartId = 0

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    lastStartId = startId
    when (intent?.action) {
      ACTION_FOLLOW -> follow(intent)
      ACTION_CANCEL -> {
        // The app sees the download is gone and offers the update again.
        downloads().remove(intent.getLongExtra(EXTRA_ID, NO_ID))
        finish()
      }
      // Dismissed, or restarted with nothing to follow.
      else -> finish()
    }
    return START_REDELIVER_INTENT
  }

  private fun follow(intent: Intent) {
    main.removeCallbacksAndMessages(null)
    id = intent.getLongExtra(EXTRA_ID, NO_ID)
    version = intent.getStringExtra(EXTRA_VERSION).orEmpty()
    expectedSize = intent.getLongExtra(EXTRA_SIZE, 0)
    val view = ProgressView.of(version, expectedSize, DownloadSnapshot("pending", 0, 0, 0))
    shown = view
    try {
      val notification = notification(view)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        startForeground(UpdateNotifications.PROGRESS_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
      } else {
        startForeground(UpdateNotifications.PROGRESS_ID, notification)
      }
    } catch (e: RuntimeException) {
      // Android can refuse this when it restarts the service by itself while
      // the app is in the background. The download isn't affected.
      Log.w(TAG, "Couldn't show update progress", e)
      finish()
      return
    }
    poll()
  }

  private fun poll() {
    val polled = id
    reader.post {
      val snapshot = try {
        DownloadSnapshot.read(downloads(), polled)
      } catch (e: RuntimeException) {
        Log.w(TAG, "Couldn't read the download", e)
        null
      }
      main.post { if (polled == id) update(snapshot) }
    }
  }

  private fun update(snapshot: DownloadSnapshot?) {
    when (snapshot?.status) {
      // Cancelled, or already picked up by the app.
      "missing" -> return finish()
      "successful", "failed" -> {
        UpdateNotifications.showResult(this, version, succeeded = snapshot.status == "successful")
        return finish()
      }
      null -> Unit
      else -> {
        val view = ProgressView.of(version, expectedSize, snapshot)
        if (view != shown) {
          shown = view
          UpdateNotifications.showProgress(this, notification(view))
        }
      }
    }
    main.postDelayed(::poll, POLL_MS)
  }

  private fun notification(view: ProgressView) =
    UpdateNotifications.progress(this, view, cancel = command(ACTION_CANCEL), dismissed = command(ACTION_DISMISSED))

  private fun command(action: String): PendingIntent = PendingIntent.getService(
    this,
    0,
    Intent(this, ApkProgressService::class.java).setAction(action).putExtra(EXTRA_ID, id),
    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
  )

  private fun finish() {
    id = NO_ID
    main.removeCallbacksAndMessages(null)
    stopForeground(STOP_FOREGROUND_REMOVE)
    // With the id, Android keeps the service if another download has just asked for it.
    stopSelf(lastStartId)
  }

  // Android 15 and later stop this type of service after 6 hours in a day.
  override fun onTimeout(startId: Int, fgsType: Int) = finish()

  override fun onDestroy() {
    id = NO_ID
    main.removeCallbacksAndMessages(null)
    worker.quitSafely()
    super.onDestroy()
  }

  private fun downloads() = getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager

  companion object {
    private const val TAG = "ApkProgressService"
    private const val NO_ID = -1L
    private const val POLL_MS = 1000L
    private const val ACTION_FOLLOW = "expo.modules.apkdownload.FOLLOW"
    private const val ACTION_CANCEL = "expo.modules.apkdownload.CANCEL"
    private const val ACTION_DISMISSED = "expo.modules.apkdownload.DISMISSED"
    private const val EXTRA_ID = "id"
    private const val EXTRA_VERSION = "version"
    private const val EXTRA_SIZE = "size"

    /** Starts showing progress for a download. Call while the app is on screen; false if Android refused. */
    fun follow(context: Context, id: Long, version: String, expectedSize: Long): Boolean {
      val intent = Intent(context, ApkProgressService::class.java)
        .setAction(ACTION_FOLLOW)
        .putExtra(EXTRA_ID, id)
        .putExtra(EXTRA_VERSION, version)
        .putExtra(EXTRA_SIZE, expectedSize)
      return try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          context.startForegroundService(intent)
        } else {
          context.startService(intent)
        }
        true
      } catch (e: RuntimeException) {
        Log.w(TAG, "Couldn't start the update progress service", e)
        false
      }
    }
  }
}
