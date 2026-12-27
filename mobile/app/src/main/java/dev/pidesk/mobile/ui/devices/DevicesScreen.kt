package dev.pidesk.mobile.ui.devices

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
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
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.pidesk.mobile.BuildConfig
import dev.pidesk.mobile.data.HostSnapshot
import dev.pidesk.mobile.protocol.ConnectionState
import dev.pidesk.mobile.protocol.TransportKind
import dev.pidesk.mobile.ui.theme.PiDeskBrandMark
import dev.pidesk.mobile.ui.theme.PiDeskColors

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
    onDelete: (String) -> Unit,
    pairingInProgress: Boolean = false,
    pairingError: String?,
    onClearError: () -> Unit,
    refreshingHosts: Boolean = false,
    onRefreshHosts: () -> Unit = {},
    hasUpdate: Boolean = false,
    downloadingUpdate: Boolean = false,
    updateProgress: Float = 0f,
    onStartUpdate: () -> Unit = {},
) {
    var showAddMenu by remember { mutableStateOf(false) }
    var showManualDialog by remember { mutableStateOf(false) }
    var renameTarget by remember { mutableStateOf<HostSnapshot?>(null) }

    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            Column {
                TopAppBar(
                    colors = TopAppBarDefaults.topAppBarColors(
                        containerColor = MaterialTheme.colorScheme.background,
                    ),
                    title = {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            PiDeskBrandMark(modifier = Modifier.size(26.dp), showBackground = true)
                            Text(
                                "PiDesk",
                                fontWeight = FontWeight.SemiBold,
                                fontSize = 19.sp,
                            )
                            Surface(
                                shape = RoundedCornerShape(999.dp),
                                color = MaterialTheme.colorScheme.surfaceVariant,
                            ) {
                                Text(
                                    "v${BuildConfig.VERSION_NAME}",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
                                )
                            }
                        }
                    },
                    actions = {
                        if (hasUpdate || downloadingUpdate) {
                            val updateGreen = if (isSystemInDarkTheme()) {
                                PiDeskColors.StatusOnlineDark
                            } else {
                                PiDeskColors.StatusOnlineLight
                            }
                            IconButton(
                                enabled = !downloadingUpdate,
                                onClick = onStartUpdate,
                            ) {
                                if (downloadingUpdate) {
                                    if (updateProgress > 0f) {
                                        CircularProgressIndicator(
                                            progress = { updateProgress.coerceIn(0f, 1f) },
                                            modifier = Modifier.size(18.dp),
                                            strokeWidth = 2.dp,
                                            color = updateGreen,
                                        )
                                    } else {
                                        CircularProgressIndicator(
                                            modifier = Modifier.size(18.dp),
                                            strokeWidth = 2.dp,
                                            color = updateGreen,
                                        )
                                    }
                                } else {
                                    Box {
                                        AppUpdateIcon(tint = updateGreen)
                                        Box(
                                            modifier = Modifier
                                                .size(7.dp)
                                                .clip(CircleShape)
                                                .background(updateGreen)
                                                .align(Alignment.TopEnd),
                                        )
                                    }
                                }
                            }
                        }
                        Box {
                            IconButton(onClick = { showAddMenu = true }) {
                                Icon(
                                    Icons.Default.Add,
                                    contentDescription = "添加电脑",
                                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                            DropdownMenu(
                                expanded = showAddMenu,
                                onDismissRequest = { showAddMenu = false },
                                containerColor = MaterialTheme.colorScheme.surface,
                                shape = RoundedCornerShape(14.dp),
                            ) {
                                DropdownMenuItem(
                                    text = { Text("扫一扫") },
                                    leadingIcon = {
                                        QrScanMenuIcon(tint = MaterialTheme.colorScheme.onSurfaceVariant)
                                    },
                                    onClick = {
                                        showAddMenu = false
                                        onScanQr()
                                    },
                                )
                                DropdownMenuItem(
                                    text = { Text("手动配对") },
                                    leadingIcon = {
                                        Icon(
                                            Icons.Default.Edit,
                                            contentDescription = null,
                                            modifier = Modifier.size(18.dp),
                                            tint = MaterialTheme.colorScheme.onSurfaceVariant,
                                        )
                                    },
                                    onClick = {
                                        showAddMenu = false
                                        showManualDialog = true
                                    },
                                )
                            }
                        }
                    },
                )
                HorizontalDivider(color = MaterialTheme.colorScheme.outline)
            }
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
                Spacer(Modifier.height(14.dp))
                Text(
                    "已绑定 ${hosts.size} 台电脑 · $onlineCount 台在线",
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
                    LazyColumn(
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                        contentPadding = PaddingValues(bottom = 24.dp),
                        modifier = Modifier.fillMaxSize(),
                    ) {
                        items(hosts, key = { it.host.hostId }) { snap ->
                            HostCard(
                                snap = snap,
                                onClick = { onOpenHost(snap.host.hostId) },
                                onReconnect = { onReconnect(snap.host.hostId) },
                                onRename = { renameTarget = snap },
                                onTogglePin = { onTogglePin(snap.host.hostId) },
                                onDelete = { onDelete(snap.host.hostId) },
                            )
                        }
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
    onClick: () -> Unit,
    onReconnect: () -> Unit,
    onRename: () -> Unit,
    onTogglePin: () -> Unit,
    onDelete: () -> Unit,
) {
    var menuOpen by remember { mutableStateOf(false) }
    val isDark = isSystemInDarkTheme()
    val (statusColor, statusLabel) = when (snap.state) {
        ConnectionState.ONLINE -> if (snap.transport == TransportKind.LAN) {
            (if (isDark) PiDeskColors.StatusOnlineDark else PiDeskColors.StatusOnlineLight) to "局域网直连"
        } else {
            (if (isDark) PiDeskColors.StatusRelayDark else PiDeskColors.StatusRelayLight) to "中继连接"
        }
        ConnectionState.CONNECTING ->
            (if (isDark) PiDeskColors.StatusConnectingDark else PiDeskColors.StatusConnectingLight) to "连接中…"
        ConnectionState.ERROR -> MaterialTheme.colorScheme.error to "连接失败"
        ConnectionState.OFFLINE -> PiDeskColors.StatusOffline to "离线"
    }
    val runningCount = snap.liveSessions.count { it.isStreaming }
    val availableHarnesses = snap.harnesses.filter { it.available }.map { it.name }

    Surface(
        shape = RoundedCornerShape(16.dp),
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(
            width = 1.dp,
            color = if (snap.state == ConnectionState.ONLINE) {
                statusColor.copy(alpha = 0.28f)
            } else {
                MaterialTheme.colorScheme.outline
            },
        ),
        modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).clickable(onClick = onClick),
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
                if (snap.state == ConnectionState.OFFLINE || snap.state == ConnectionState.ERROR) {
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
            if (!snap.error.isNullOrBlank() && snap.state != ConnectionState.ONLINE) {
                Spacer(Modifier.height(8.dp))
                Text(
                    snap.error,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(end = 10.dp),
                )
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

/** Crisp circular upgrade-arrow glyph so the top bar reads as "Update" instead of "Refresh". */
@Composable
private fun AppUpdateIcon(
    tint: Color,
    modifier: Modifier = Modifier,
) {
    Canvas(
        modifier = modifier
            .size(22.dp)
            .semantics { contentDescription = "检查更新" },
    ) {
        val stroke = Stroke(width = 1.75.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
        val w = size.width
        val h = size.height
        val cx = w / 2f
        val cy = h / 2f
        drawCircle(
            color = tint,
            radius = w * 0.41f,
            center = Offset(cx, cy),
            style = stroke,
        )
        drawLine(
            color = tint,
            start = Offset(cx, h * 0.67f),
            end = Offset(cx, h * 0.33f),
            strokeWidth = stroke.width,
            cap = StrokeCap.Round,
        )
        val head = Path().apply {
            moveTo(cx - w * 0.16f, h * 0.47f)
            lineTo(cx, h * 0.31f)
            lineTo(cx + w * 0.16f, h * 0.47f)
        }
        drawPath(path = head, color = tint, style = stroke)
    }
}

/** Crisp four-corner viewfinder + scan line glyph for the "扫一扫" menu item. */
@Composable
private fun QrScanMenuIcon(
    tint: Color,
    modifier: Modifier = Modifier,
) {
    Canvas(modifier = modifier.size(18.dp)) {
        val stroke = Stroke(width = 1.65.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
        val w = size.width
        val h = size.height
        val inset = w * 0.14f
        val arm = w * 0.22f
        val corners = Path().apply {
            // Top-left
            moveTo(inset, inset + arm)
            lineTo(inset, inset)
            lineTo(inset + arm, inset)
            // Top-right
            moveTo(w - inset - arm, inset)
            lineTo(w - inset, inset)
            lineTo(w - inset, inset + arm)
            // Bottom-left
            moveTo(inset, h - inset - arm)
            lineTo(inset, h - inset)
            lineTo(inset + arm, h - inset)
            // Bottom-right
            moveTo(w - inset - arm, h - inset)
            lineTo(w - inset, h - inset)
            lineTo(w - inset, h - inset - arm)
        }
        drawPath(path = corners, color = tint, style = stroke)
        drawLine(
            color = tint,
            start = Offset(inset + w * 0.08f, h / 2f),
            end = Offset(w - inset - w * 0.08f, h / 2f),
            strokeWidth = stroke.width,
            cap = StrokeCap.Round,
        )
    }
}
