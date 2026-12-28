package dev.pidesk.mobile.ui.devices

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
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
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.pidesk.mobile.BuildConfig
import dev.pidesk.mobile.ui.theme.PiDeskBrandMark
import dev.pidesk.mobile.ui.theme.PiDeskColors

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun DevicesTopBar(
    hasUpdate: Boolean,
    downloadingUpdate: Boolean,
    updateProgress: Float,
    onStartUpdate: () -> Unit,
    onScanQr: () -> Unit,
    onManualPair: () -> Unit,
) {
    var showAddMenu by remember { mutableStateOf(false) }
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
                                onManualPair()
                            },
                        )
                    }
                }
            },
        )
        HorizontalDivider(color = MaterialTheme.colorScheme.outline)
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
