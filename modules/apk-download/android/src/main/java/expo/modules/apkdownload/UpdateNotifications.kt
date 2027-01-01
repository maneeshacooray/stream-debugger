package expo.modules.apkdownload

import android.app.ActivityManager
import android.app.DownloadManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.graphics.drawable.Icon
import android.os.Build

// The updater's notifications. The progress one asks to be an Android 16 Live
// Update, which also shows as a chip beside the clock while another app is
// open. Android only promotes it when all of these hold: it is ongoing, has a
// title, uses a standard style such as ProgressStyle, is not colorized, has no
// custom views, and the user hasn't turned Live Updates off for the app.
// Everywhere else the same notification is an ordinary progress bar.
// https://developer.android.com/develop/ui/views/notifications/live-update
internal object UpdateNotifications {
  const val PROGRESS_ID = 4101
  private const val RESULT_ID = 4102
  private const val CHANNEL_ID = "updates"

  // Notification.EXTRA_REQUEST_PROMOTED_ONGOING, which SDK 36 doesn't have as
  // a constant. NotificationCompat.setRequestPromotedOngoing sets the same key.
  private const val EXTRA_REQUEST_PROMOTED_ONGOING = "android.requestPromotedOngoing"

  private fun manager(context: Context) =
    context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

  /** False if the user has turned off the app's notifications, or the updates channel. */
  fun allowed(context: Context): Boolean {
    val manager = manager(context)
    if (!manager.areNotificationsEnabled()) return false
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return true
    ensureChannel(context)
    return manager.getNotificationChannel(CHANNEL_ID)?.importance != NotificationManager.IMPORTANCE_NONE
  }

  private fun ensureChannel(context: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val channel = NotificationChannel(CHANNEL_ID, "App updates", NotificationManager.IMPORTANCE_LOW)
    channel.description = "Progress while an update downloads"
    channel.setShowBadge(false)
    manager(context).createNotificationChannel(channel)
  }

  private fun builder(context: Context): Notification.Builder {
    ensureChannel(context)
    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Notification.Builder(context, CHANNEL_ID)
    } else {
      @Suppress("DEPRECATION")
      Notification.Builder(context).setPriority(Notification.PRIORITY_LOW)
    }
    return builder
      .setSmallIcon(R.drawable.apkdownload_ic_notification)
      .setShowWhen(false)
      .setContentIntent(openApp(context))
  }

  private fun openApp(context: Context): PendingIntent? {
    val intent = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return null
    return PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
  }

  fun progress(context: Context, view: ProgressView, cancel: PendingIntent, dismissed: PendingIntent): Notification {
    val builder = builder(context)
      .setContentTitle(view.title)
      .setContentText(view.text)
      .setCategory(Notification.CATEGORY_PROGRESS)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setDeleteIntent(dismissed)
      .addAction(
        Notification.Action.Builder(
          Icon.createWithResource(context, R.drawable.apkdownload_ic_notification),
          "Cancel",
          cancel
        ).build()
      )
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      // Otherwise Android may hold a foreground service's notification back for 10 seconds.
      builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
    }
    if (Build.VERSION.SDK_INT >= 36) {
      // The bar runs to 100 when it has no segments of its own.
      builder.setStyle(
        Notification.ProgressStyle()
          .setProgress(view.percent ?: 0)
          .setProgressIndeterminate(view.percent == null)
      )
      builder.setShortCriticalText(view.chip)
      builder.extras.putBoolean(EXTRA_REQUEST_PROMOTED_ONGOING, true)
    } else {
      builder.setProgress(100, view.percent ?: 0, view.percent == null)
    }
    return builder.build()
  }

  fun showProgress(context: Context, notification: Notification) {
    manager(context).notify(PROGRESS_ID, notification)
  }

  /**
   * Says how a download ended, when the app isn't on screen to say it itself.
   * An ordinary notification: a Live Update is only for something in progress.
   */
  fun showResult(context: Context, version: String, succeeded: Boolean) {
    if (appOnScreen()) return
    manager(context).notify(
      RESULT_ID,
      builder(context)
        .setContentTitle(if (succeeded) "Stream Debugger $version is ready to install" else "The update to $version didn't download")
        .setContentText(if (succeeded) "Tap to install it" else "Tap to open the app and try again")
        .setAutoCancel(true)
        .build()
    )
  }

  /** The app is dealing with the finished download, so the notification about it can go. */
  fun clearResult(context: Context) {
    manager(context).cancel(RESULT_ID)
  }

  // ApkProgressService alone counts as IMPORTANCE_FOREGROUND_SERVICE, not this.
  private fun appOnScreen(): Boolean {
    val info = ActivityManager.RunningAppProcessInfo()
    ActivityManager.getMyMemoryState(info)
    return info.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
  }
}

/** What the progress notification and its chip say for one reading of the download. */
internal data class ProgressView(
  val title: String,
  val text: String,
  /** Null while there is nothing to measure yet. */
  val percent: Int?,
  /** The chip fits about 6 characters in full. */
  val chip: String?
) {
  companion object {
    fun of(version: String, expectedSize: Long, snapshot: DownloadSnapshot): ProgressView {
      val total = if (snapshot.total > 0) snapshot.total else expectedSize
      val started = total > 0 && snapshot.received > 0
      val percent = if (started) (snapshot.received * 100 / total).toInt().coerceIn(0, 100) else null
      val paused = snapshot.status == "paused"
      val waiting = when {
        !paused -> null
        snapshot.reason == DownloadManager.PAUSED_WAITING_FOR_NETWORK -> "Waiting for a connection"
        snapshot.reason == DownloadManager.PAUSED_QUEUED_FOR_WIFI -> "Waiting for Wi-Fi"
        snapshot.reason == DownloadManager.PAUSED_WAITING_TO_RETRY -> "Connection dropped, retrying"
        else -> "Paused"
      }
      return ProgressView(
        title = "Downloading Stream Debugger $version",
        text = waiting ?: if (started) "${mb(snapshot.received)} of ${mb(total)} MB" else "Starting",
        percent = percent,
        chip = if (paused) "Paused" else percent?.let { "$it%" }
      )
    }

    private fun mb(bytes: Long) = Math.round(bytes / 1e6)
  }
}
