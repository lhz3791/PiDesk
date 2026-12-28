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
import androidx.core.content.IntentCompat
import java.util.UUID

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
                val open = intent?.let { IntentCompat.getParcelableExtra(it, EXTRA_OPEN, PendingIntent::class.java) }
                startForeground(FOREGROUND_ID, buildStatusNotification(this, open))
            }
        }
        return START_NOT_STICKY
    }

    companion object {
        const val CHANNEL_STATUS = "pidesk_status"
        const val CHANNEL_ALERTS = "pidesk_alerts"
        private const val FOREGROUND_ID = 1001
        private const val ACTION_STOP = "dev.pidesk.mobile.STOP"
        private const val EXTRA_OPEN = "open"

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

        internal fun start(context: Context, task: RunningTask) {
            ensureChannels(context)
            val intent = Intent(context, RemoteForegroundService::class.java)
                .putExtra(EXTRA_OPEN, openSession(context, task.hostId, task.target))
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

        internal const val ALERT_ACTIVITY = "dev.pidesk.mobile.OpenAlert"

        private fun openSession(context: Context, hostId: String, target: SessionTarget?): PendingIntent {
            val openIntent = Intent().setClassName(context, ALERT_ACTIVITY).apply {
                // Extras alone do not distinguish pending intents.
                action = UUID.randomUUID().toString()
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                putExtra("hostId", hostId)
                putExtra("sessionPath", target?.path)
                putExtra("cwd", target?.cwd)
            }
            return PendingIntent.getActivity(
                context,
                0,
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
        }

        internal fun notifyAlert(
            context: Context,
            title: String,
            body: String,
            hostId: String,
            target: SessionTarget?,
            completion: Boolean = false,
        ) {
            ensureChannels(context)
            val notification = NotificationCompat.Builder(context, CHANNEL_ALERTS)
                .setSmallIcon(android.R.drawable.stat_notify_chat)
                .setContentTitle(title)
                .setContentText(body)
                .setAutoCancel(true)
                .setContentIntent(openSession(context, hostId, target))
                .build()
            val mgr = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            // Both the native background listener and the renderer can report the same turn.
            val tag = if (completion && target != null) "$hostId:${target.path}" else UUID.randomUUID().toString()
            mgr.notify(tag, 0, notification)
        }

        private fun buildStatusNotification(context: Context, open: PendingIntent?): Notification {
            return NotificationCompat.Builder(context, CHANNEL_STATUS)
                .setSmallIcon(android.R.drawable.stat_notify_sync)
                .setContentTitle("PiDesk")
                .setContentText("Agent working…")
                .setOngoing(true)
                .setContentIntent(open)
                .build()
        }
    }
}
