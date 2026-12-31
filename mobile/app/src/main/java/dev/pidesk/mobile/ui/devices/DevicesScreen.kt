package dev.pidesk.mobile.ui.devices

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Star
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.pidesk.mobile.BuildConfig
import dev.pidesk.mobile.data.HostSnapshot
import dev.pidesk.mobile.protocol.ConnectionState
import dev.pidesk.mobile.protocol.TransportKind
import dev.pidesk.mobile.ui.theme.PiDeskColors
import dev.pidesk.mobile.update.AvailableUpdate
import java.util.Locale

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DevicesScreen(
    hosts: List<HostSnapshot>,
    onOpenHost: (String) -> Unit,
    onScanQr: () -> Unit,
    onManualPair: (String) -> Unit,
    onReconnect: (String) -> Unit,
    onRename: (String, String) -> Unit,
    onTogglePin: (String) -> Unit,
    onMove: (String, String) -> Unit,
    onDelete: (String) -> Unit,
    pairingInProgress: Boolean = false,
    pairingError: String?,
    onClearError: () -> Unit,
    refreshingHosts: Boolean = false,
    onRefreshHosts: () -> Unit = {},
    availableUpdate: AvailableUpdate? = null,
    showUpdateDialog: Boolean = false,
    downloadingUpdate: Boolean = false,
    updateProgress: Float = 0f,
    onOpenUpdateDialog: () -> Unit = {},
    onDismissUpdateDialog: () -> Unit = {},
    onStartUpdate: () -> Unit = {},
) {
    var showManualDialog by remember { mutableStateOf(false) }
    var renameTarget by remember { mutableStateOf<HostSnapshot?>(null) }

    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            DevicesTopBar(
                hasUpdate = availableUpdate != null,
                downloadingUpdate = downloadingUpdate,
                updateProgress = updateProgress,
                onStartUpdate = onOpenUpdateDialog,
                onScanQr = onScanQr,
                onManualPair = { showManualDialog = true },
            )
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .padding(horizontal = 16.dp),
        ) {
            if (pairingInProgress) {
                Spacer(Modifier.height(12.dp))
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = MaterialTheme.colorScheme.primaryContainer,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(16.dp),
                            strokeWidth = 2.dp,
                            color = MaterialTheme.colorScheme.onPrimaryContainer,
                        )
                        Text(
                            "正在配对电脑…",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onPrimaryContainer,
                        )
                    }
                }
            }
            if (!pairingError.isNullOrBlank()) {
                Spacer(Modifier.height(12.dp))
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = MaterialTheme.colorScheme.errorContainer,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            pairingError,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onErrorContainer,
                            modifier = Modifier.weight(1f),
                        )
                        TextButton(onClick = onClearError) { Text("关闭") }
                    }
                }
            }

            if (hosts.isEmpty()) {
                EmptyDevicesState(
                    onScanQr = onScanQr,
                    onManualPair = { showManualDialog = true },
                )
            } else {
                val onlineCount = hosts.count { it.state == ConnectionState.ONLINE }
                val pinnedCount = hosts.count { it.host.pinned }
                val sortable = pinnedCount > 1 || hosts.size - pinnedCount > 1
                Spacer(Modifier.height(14.dp))
                Text(
                    "已绑定 ${hosts.size} 台电脑 · $onlineCount 台在线" +
                        if (sortable) " · 长按拖动排序" else "",
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(horizontal = 2.dp),
                )
                Spacer(Modifier.height(10.dp))
                PullToRefreshBox(
                    isRefreshing = refreshingHosts,
                    onRefresh = onRefreshHosts,
                    modifier = Modifier.fillMaxSize(),
                ) {
                    DeviceList(hosts, pinnedCount, onMove) { snap, modifier ->
                        val id = snap.host.hostId
                        HostCard(
                            snap = snap,
                            modifier = modifier,
                            onClick = { onOpenHost(id) },
                            onReconnect = { onReconnect(id) },
                            onRename = { renameTarget = snap },
                            onTogglePin = { onTogglePin(id) },
                            onDelete = { onDelete(id) },
                        )
                    }
                }
            }
        }
    }

    if (showManualDialog) {
        var code by remember { mutableStateOf("") }
        AlertDialog(
            shape = RoundedCornerShape(20.dp),
            containerColor = MaterialTheme.colorScheme.surface,
            onDismissRequest = { showManualDialog = false },
            title = { Text("手动配对电脑", fontWeight = FontWeight.SemiBold) },
            text = {
                OutlinedTextField(
                    value = code,
                    onValueChange = { code = it },
                    label = { Text("粘贴配对码") },
                    placeholder = { Text("pidesk://pair?d=...") },
                    shape = RoundedCornerShape(12.dp),
                    maxLines = 4,
                    modifier = Modifier.fillMaxWidth(),
                )
            },
            confirmButton = {
                Button(
                    enabled = code.isNotBlank(),
                    shape = RoundedCornerShape(10.dp),
                    onClick = {
                        showManualDialog = false
                        onManualPair(code)
                    },
                ) { Text("开始配对") }
            },
            dismissButton = {
                TextButton(onClick = { showManualDialog = false }) { Text("取消") }
            },
        )
    }

    renameTarget?.let { target ->
        var alias by remember(target.host.hostId) { mutableStateOf(target.host.alias) }
        AlertDialog(
            shape = RoundedCornerShape(20.dp),
            containerColor = MaterialTheme.colorScheme.surface,
            onDismissRequest = { renameTarget = null },
            title = { Text("重命名设备", fontWeight = FontWeight.SemiBold) },
            text = {
                OutlinedTextField(
                    value = alias,
                    onValueChange = { alias = it },
                    label = { Text("设备名称") },
                    shape = RoundedCornerShape(12.dp),
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
            },
            confirmButton = {
                Button(
                    enabled = alias.isNotBlank(),
                    shape = RoundedCornerShape(10.dp),
                    onClick = {
                        onRename(target.host.hostId, alias)
                        renameTarget = null
                    },
                ) { Text("保存") }
            },
            dismissButton = {
                TextButton(onClick = { renameTarget = null }) { Text("取消") }
            },
        )
    }

    if (showUpdateDialog) {
        availableUpdate?.let { update ->
            val sizeText = if (update.asset.size > 0L) {
                String.format(Locale.US, "%.1f MB", update.asset.size / (1024.0 * 1024.0))
            } else {
                null
            }
            val dateText = update.publishedAt?.takeIf { it.length >= 10 }?.substring(0, 10)
            val meta = listOfNotNull(
                "v${BuildConfig.VERSION_NAME} → v${update.version}",
                dateText?.let { "发布于 $it" },
                sizeText,
            ).joinToString(" · ")
            val rawNotes = update.notes?.trim().takeUnless { it.isNullOrEmpty() }

            AlertDialog(
                shape = RoundedCornerShape(20.dp),
                containerColor = MaterialTheme.colorScheme.surface,
                onDismissRequest = onDismissUpdateDialog,
                title = { Text("发现新版本", fontWeight = FontWeight.SemiBold) },
                text = {
                    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text(
                            meta,
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        Surface(
                            shape = RoundedCornerShape(12.dp),
                            color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.45f),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(max = 300.dp)
                                    .verticalScroll(rememberScrollState())
                                    .padding(12.dp),
                            ) {
                                if (rawNotes != null) {
                                    ReleaseNotesMarkdown(markdown = rawNotes)
                                } else {
                                    Text(
                                        "本次更新未附带详细说明。",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                            }
                        }
                    }
                },
                confirmButton = {
                    Button(
                        enabled = !downloadingUpdate,
                        shape = RoundedCornerShape(10.dp),
                        onClick = onStartUpdate,
                    ) { Text(if (downloadingUpdate) "下载中…" else "立即更新") }
                },
                dismissButton = {
                    TextButton(onClick = onDismissUpdateDialog) { Text("稍后") }
                },
            )
        }
    }
}

@Composable
private fun EmptyDevicesState(
    onScanQr: () -> Unit,
    onManualPair: () -> Unit,
) {
    Column(
        modifier = Modifier.fillMaxSize().padding(horizontal = 8.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Text(
            "连接你的电脑端 PiDesk",
            style = MaterialTheme.typography.titleLarge,
            fontWeight = FontWeight.SemiBold,
        )
        Spacer(Modifier.height(6.dp))
        Text(
            "随时随地查看并接续 Pi / OpenCode / Codex 会话",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Spacer(Modifier.height(22.dp))
        Surface(
            shape = RoundedCornerShape(16.dp),
            color = MaterialTheme.colorScheme.surface,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(
                modifier = Modifier.padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                SetupStep("1", "在电脑端打开 设置 → 远程访问")
                SetupStep("2", "打开开关后直接扫码即可配对")
                SetupStep("3", "点击下方按钮扫码即可加密直连")
            }
        }
        Spacer(Modifier.height(22.dp))
        Button(
            onClick = onScanQr,
            shape = RoundedCornerShape(12.dp),
            modifier = Modifier.fillMaxWidth().height(48.dp),
        ) {
            Text("扫码添加电脑", fontWeight = FontWeight.Medium)
        }
        Spacer(Modifier.height(10.dp))
        OutlinedButton(
            onClick = onManualPair,
            shape = RoundedCornerShape(12.dp),
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            modifier = Modifier.fillMaxWidth().height(46.dp),
        ) {
            Text("手动粘贴配对码", color = MaterialTheme.colorScheme.onSurface)
        }
    }
}

@Composable
private fun SetupStep(index: String, text: String) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Surface(
            shape = CircleShape,
            color = MaterialTheme.colorScheme.primaryContainer,
            modifier = Modifier.size(24.dp),
        ) {
            Box(contentAlignment = Alignment.Center) {
                Text(
                    index,
                    style = MaterialTheme.typography.labelSmall,
                    fontWeight = FontWeight.SemiBold,
                    color = MaterialTheme.colorScheme.onPrimaryContainer,
                )
            }
        }
        Text(text, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurface)
    }
}

@Composable
private fun HostCard(
    snap: HostSnapshot,
    modifier: Modifier,
    onClick: () -> Unit,
    onReconnect: () -> Unit,
    onRename: () -> Unit,
    onTogglePin: () -> Unit,
    onDelete: () -> Unit,
) {
    var menuOpen by remember { mutableStateOf(false) }
    val isDark = isSystemInDarkTheme()
    // Show the initial check, but keep later background retries quiet.
    val checking = snap.state == ConnectionState.CONNECTING && snap.error == null
    val online = snap.state == ConnectionState.ONLINE
    val (statusColor, statusLabel) = when {
        checking -> MaterialTheme.colorScheme.primary to "连接中"
        !online -> PiDeskColors.StatusOffline to "离线"
        snap.transport == TransportKind.LAN ->
            (if (isDark) PiDeskColors.StatusOnlineDark else PiDeskColors.StatusOnlineLight) to "局域网直连"
        else -> (if (isDark) PiDeskColors.StatusRelayDark else PiDeskColors.StatusRelayLight) to "中继连接"
    }
    val runningCount = snap.runningCount
    val availableHarnesses = snap.harnesses.filter { it.available }.map { it.name }

    Surface(
        shape = RoundedCornerShape(16.dp),
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(
            width = 1.dp,
            color = if (online) {
                statusColor.copy(alpha = 0.28f)
            } else {
                MaterialTheme.colorScheme.outline
            },
        ),
        modifier = modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).clickable(onClick = onClick),
    ) {
        Column(modifier = Modifier.padding(start = 16.dp, end = 6.dp, top = 12.dp, bottom = 14.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                Box(
                    modifier = Modifier
                        .size(9.dp)
                        .clip(CircleShape)
                        .background(statusColor),
                )
                Spacer(Modifier.width(10.dp))
                Text(
                    snap.host.alias,
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                if (snap.host.pinned) {
                    Icon(
                        Icons.Default.Star,
                        contentDescription = "Pinned",
                        modifier = Modifier.size(16.dp),
                        tint = MaterialTheme.colorScheme.primary,
                    )
                    Spacer(Modifier.width(4.dp))
                }
                Box {
                    IconButton(onClick = { menuOpen = true }, modifier = Modifier.size(36.dp)) {
                        Icon(
                            Icons.Default.MoreVert,
                            contentDescription = "More",
                            modifier = Modifier.size(18.dp),
                            tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
                        DropdownMenuItem(
                            text = { Text("重新连接") },
                            leadingIcon = { Icon(Icons.Default.Refresh, null) },
                            onClick = { menuOpen = false; onReconnect() },
                        )
                        DropdownMenuItem(
                            text = { Text(if (snap.host.pinned) "取消置顶" else "置顶") },
                            leadingIcon = { Icon(Icons.Default.Star, null) },
                            onClick = { menuOpen = false; onTogglePin() },
                        )
                        DropdownMenuItem(
                            text = { Text("重命名") },
                            leadingIcon = { Icon(Icons.Default.Edit, null) },
                            onClick = { menuOpen = false; onRename() },
                        )
                        DropdownMenuItem(
                            text = { Text("删除") },
                            leadingIcon = { Icon(Icons.Default.Delete, null) },
                            onClick = { menuOpen = false; onDelete() },
                        )
                    }
                }
            }
            Spacer(Modifier.height(6.dp))
            Row(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.padding(end = 10.dp),
            ) {
                StatusPill(text = statusLabel, color = statusColor)
                if (runningCount > 0) {
                    StatusPill(text = "运行中 $runningCount", color = MaterialTheme.colorScheme.primary)
                }
                Spacer(Modifier.weight(1f))
                if (!online && !checking) {
                    TextButton(
                        onClick = onReconnect,
                        contentPadding = PaddingValues(horizontal = 8.dp, vertical = 0.dp),
                        modifier = Modifier.height(26.dp),
                    ) {
                        Text("重试", style = MaterialTheme.typography.labelSmall)
                    }
                }
            }
            if (availableHarnesses.isNotEmpty()) {
                Spacer(Modifier.height(10.dp))
                Row(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    modifier = Modifier.padding(end = 10.dp),
                ) {
                    for (name in availableHarnesses) {
                        Surface(
                            shape = RoundedCornerShape(6.dp),
                            color = MaterialTheme.colorScheme.surfaceVariant,
                        ) {
                            Text(
                                name,
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.padding(horizontal = 7.dp, vertical = 3.dp),
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun StatusPill(text: String, color: Color) {
    Surface(
        shape = RoundedCornerShape(999.dp),
        color = color.copy(alpha = 0.11f),
        border = BorderStroke(0.5.dp, color.copy(alpha = 0.3f)),
    ) {
        Text(
            text,
            style = MaterialTheme.typography.labelSmall,
            color = color,
            fontWeight = FontWeight.Medium,
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
        )
    }
}
