package dev.pidesk.mobile.service

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import dev.pidesk.mobile.MainActivity

class RemoteForegroundService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        ensureChannels(this)
        when (intent?.action) {
            ACTION_STOP -> {
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
                return START_NOT_STICKY
            }
            else -> {
                val text = intent?.getStringExtra(EXTRA_TEXT) ?: "Remote session active"
                startForeground(FOREGROUND_ID, buildStatusNotification(this, text))
            }
        }
        return START_NOT_STICKY
    }

    companion object {
        const val CHANNEL_STATUS = "pidesk_status"
        const val CHANNEL_ALERTS = "pidesk_alerts"
        private const val FOREGROUND_ID = 1001
        private const val ACTION_STOP = "dev.pidesk.mobile.STOP"
        private const val EXTRA_TEXT = "text"

        fun ensureChannels(context: Context) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
            val mgr = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            if (mgr.getNotificationChannel(CHANNEL_STATUS) == null) {
                mgr.createNotificationChannel(
                    NotificationChannel(CHANNEL_STATUS, "Active remote tasks", NotificationManager.IMPORTANCE_LOW),
                )
            }
            if (mgr.getNotificationChannel(CHANNEL_ALERTS) == null) {
                mgr.createNotificationChannel(
                    NotificationChannel(CHANNEL_ALERTS, "Task & approval alerts", NotificationManager.IMPORTANCE_HIGH),
                )
            }
        }

        fun start(context: Context, text: String) {
            ensureChannels(context)
            val intent = Intent(context, RemoteForegroundService::class.java).putExtra(EXTRA_TEXT, text)
            runCatching {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(intent)
                } else {
                    context.startService(intent)
                }
            }
        }

        fun stop(context: Context) {
            val intent = Intent(context, RemoteForegroundService::class.java).setAction(ACTION_STOP)
            runCatching { context.startService(intent) }
        }

        fun notifyAlert(context: Context, title: String, body: String, hostId: String, sessionPath: String?) {
            ensureChannels(context)
            val openIntent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                putExtra("hostId", hostId)
                if (sessionPath != null) putExtra("sessionPath", sessionPath)
            }
            val pi = PendingIntent.getActivity(
                context,
                (hostId + sessionPath.orEmpty()).hashCode(),
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            val notification = NotificationCompat.Builder(context, CHANNEL_ALERTS)
                .setSmallIcon(android.R.drawable.stat_notify_chat)
                .setContentTitle(title)
                .setContentText(body)
                .setAutoCancel(true)
                .setContentIntent(pi)
                .build()
            val mgr = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            mgr.notify((System.currentTimeMillis() and 0x7fffffff).toInt(), notification)
        }

        private fun buildStatusNotification(context: Context, text: String): Notification {
            val openIntent = Intent(context, MainActivity::class.java)
            val pi = PendingIntent.getActivity(
                context,
                0,
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            return NotificationCompat.Builder(context, CHANNEL_STATUS)
                .setSmallIcon(android.R.drawable.stat_notify_sync)
                .setContentTitle("PiDesk")
                .setContentText(text)
                .setOngoing(true)
                .setContentIntent(pi)
                .build()
        }
    }
}
