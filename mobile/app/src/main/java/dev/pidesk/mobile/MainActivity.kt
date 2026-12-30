package dev.pidesk.mobile

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.core.content.ContextCompat
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import dev.pidesk.mobile.service.RemoteForegroundService
import dev.pidesk.mobile.service.SessionAlerts
import dev.pidesk.mobile.service.SessionTarget
import dev.pidesk.mobile.ui.devices.DevicesScreen
import dev.pidesk.mobile.ui.qr.QrScanScreen
import dev.pidesk.mobile.ui.session.RemoteHostWebViewScreen
import dev.pidesk.mobile.ui.theme.PiDeskTheme
import dev.pidesk.mobile.update.AppUpdater
import dev.pidesk.mobile.update.AvailableUpdate
import dev.pidesk.mobile.update.InstallOutcome
import dev.pidesk.mobile.update.UpdateCheckResult
import kotlinx.coroutines.launch
import java.net.URLDecoder
import java.net.URLEncoder

class MainActivity : ComponentActivity() {
    private var incomingIntent by mutableStateOf<Intent?>(null)
    private val notifLauncher = registerForActivityResult(ActivityResultContracts.RequestPermission()) {}

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        if (savedInstanceState == null) incomingIntent = intent
        val manager = (application as PiDeskMobileApp).sessionManager

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            notifLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
        }

        setContent {
            PiDeskTheme {
                val nav = rememberNavController()
                val scope = rememberCoroutineScope()
                val hosts by manager.hosts.collectAsState()
                var pairingError by remember { mutableStateOf<String?>(null) }
                var pairingInProgress by remember { mutableStateOf(false) }
                var refreshingHosts by remember { mutableStateOf(false) }
                var updateChecking by remember { mutableStateOf(false) }
                var availableUpdate by remember { mutableStateOf<AvailableUpdate?>(null) }
                var showUpdateDialog by remember { mutableStateOf(false) }
                var updateDownloading by remember { mutableStateOf(false) }
                var updateProgress by remember { mutableStateOf(0f) }
                val updatePrefs = remember { getSharedPreferences("pidesk_updates", MODE_PRIVATE) }

                val dismissUpdateDialog: () -> Unit = {
                    availableUpdate?.version?.let { version ->
                        updatePrefs.edit().putString("dismissed_version", version).apply()
                    }
                    showUpdateDialog = false
                }

                val checkUpdateSilent: () -> Unit = {
                    if (!updateChecking && !updateDownloading) {
                        scope.launch {
                            updateChecking = true
                            val result = AppUpdater.checkUpdate()
                            updateChecking = false
                            when (result) {
                                is UpdateCheckResult.Available -> {
                                    availableUpdate = result.update
                                    if (updatePrefs.getString("dismissed_version", null) != result.update.version) {
                                        showUpdateDialog = true
                                    }
                                }
                                is UpdateCheckResult.UpToDate,
                                is UpdateCheckResult.Unavailable,
                                -> {
                                    availableUpdate = null
                                    showUpdateDialog = false
                                }
                                is UpdateCheckResult.Error -> Unit
                            }
                        }
                    }
                }

                // Silent check at startup; the top-bar green update icon only appears when a newer version exists.
                LaunchedEffect(Unit) {
                    checkUpdateSilent()
                }

                val startUpdate: () -> Unit = {
                    val pending = availableUpdate
                    if (pending != null && !updateDownloading) {
                        scope.launch {
                            updateDownloading = true
                            updateProgress = 0f
                            runCatching {
                                val apk = AppUpdater.downloadAndVerify(this@MainActivity, pending.asset) { p ->
                                    updateProgress = p
                                }
                                if (AppUpdater.launchInstaller(this@MainActivity, apk) == InstallOutcome.NEEDS_PERMISSION) {
                                    Toast.makeText(
                                        this@MainActivity,
                                        "请允许安装未知应用后再次点击更新",
                                        Toast.LENGTH_LONG,
                                    ).show()
                                }
                            }.onFailure { err ->
                                Toast.makeText(
                                    this@MainActivity,
                                    err.message ?: "更新失败",
                                    Toast.LENGTH_LONG,
                                ).show()
                            }
                            updateDownloading = false
                        }
                    }
                }

                val startPairing: (String) -> Unit = { raw ->
                    scope.launch {
                        pairingInProgress = true
                        pairingError = null
                        runCatching { manager.pair(raw) }
                            .onFailure { pairingError = it.message ?: "配对失败" }
                            .onSuccess { pairingError = null }
                        pairingInProgress = false
                    }
                }

                LaunchedEffect(incomingIntent) {
                    val incoming = incomingIntent ?: return@LaunchedEffect
                    incomingIntent = null
                    val dataStr = incoming.dataString
                    if (dataStr != null && dataStr.startsWith("pidesk://pair")) {
                        startPairing(dataStr)
                        return@LaunchedEffect
                    }
                    val hostId = incoming.getStringExtra("hostId")?.takeIf { it.isNotBlank() }
                        ?: return@LaunchedEffect
                    val current = nav.currentBackStackEntry?.arguments?.getString("hostId")
                    if (current != hostId) {
                        nav.navigate("host/${encode(hostId)}") { popUpTo("devices") }
                    }
                    if (incoming.component?.className != RemoteForegroundService.ALERT_ACTIVITY) return@LaunchedEffect
                    val path = incoming.getStringExtra("sessionPath")?.takeIf { it.isNotBlank() }
                        ?: return@LaunchedEffect
                    val entry = nav.currentBackStackEntry ?: return@LaunchedEffect
                    SessionAlerts(entry.savedStateHandle).offer(SessionTarget(path, incoming.getStringExtra("cwd")))
                }

                NavHost(navController = nav, startDestination = "devices") {
                    composable("devices") {
                        DevicesScreen(
                            hosts = hosts,
                            onOpenHost = { hostId ->
                                nav.navigate("host/${encode(hostId)}")
                            },
                            onScanQr = { nav.navigate("qr") },
                            onManualPair = startPairing,
                            onReconnect = { manager.reconnectHost(it) },
                            onRename = { id, alias -> manager.renameHost(id, alias) },
                            onTogglePin = { manager.togglePinHost(it) },
                            onMove = manager::moveHost,
                            onDelete = { manager.removeHost(it) },
                            pairingInProgress = pairingInProgress,
                            pairingError = pairingError,
                            onClearError = { pairingError = null },
                            refreshingHosts = refreshingHosts,
                            onRefreshHosts = {
                                if (!refreshingHosts) {
                                    scope.launch {
                                        refreshingHosts = true
                                        checkUpdateSilent()
                                        runCatching { manager.refreshAllHosts() }
                                        refreshingHosts = false
                                    }
                                }
                            },
                            availableUpdate = availableUpdate,
                            showUpdateDialog = showUpdateDialog,
                            downloadingUpdate = updateDownloading,
                            updateProgress = updateProgress,
                            onOpenUpdateDialog = { if (availableUpdate != null) showUpdateDialog = true },
                            onDismissUpdateDialog = dismissUpdateDialog,
                            onStartUpdate = {
                                showUpdateDialog = false
                                startUpdate()
                            },
                        )
                    }
                    composable("qr") {
                        QrScanScreen(
                            onScanned = { raw ->
                                nav.popBackStack()
                                startPairing(raw)
                            },
                            onBack = { nav.popBackStack() },
                        )
                    }
                    composable("host/{hostId}") { entry ->
                        val hostId = decode(entry.arguments?.getString("hostId").orEmpty())
                        val snapshot = hosts.find { it.host.hostId == hostId }
                        if (snapshot != null) {
                            RemoteHostWebViewScreen(
                                manager = manager,
                                snapshot = snapshot,
                                alerts = remember(entry) { SessionAlerts(entry.savedStateHandle) },
                                onBack = { nav.popBackStack() },
                                onReconnect = { manager.reconnectHost(hostId) },
                            )
                        }
                    }
                }
            }
        }
    }

    override fun onStart() {
        super.onStart()
        (application as PiDeskMobileApp).sessionManager.setForeground(true)
    }

    override fun onStop() {
        super.onStop()
        (application as PiDeskMobileApp).sessionManager.setForeground(false)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        incomingIntent = intent
    }

    private fun encode(v: String): String = URLEncoder.encode(v, "UTF-8")
    private fun decode(v: String): String = URLDecoder.decode(v, "UTF-8")
}
