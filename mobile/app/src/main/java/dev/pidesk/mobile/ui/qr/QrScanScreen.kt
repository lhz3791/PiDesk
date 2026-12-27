package dev.pidesk.mobile.ui.qr

import android.Manifest
import android.content.pm.PackageManager
import android.util.Size
import android.view.MotionEvent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.OptIn
import androidx.camera.core.Camera
import androidx.camera.core.CameraSelector
import androidx.camera.core.ExperimentalGetImage
import androidx.camera.core.FocusMeteringAction
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.graphics.ClipOp
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.MultiFormatReader
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.common.GlobalHistogramBinarizer
import com.google.zxing.common.HybridBinarizer
import java.nio.ByteBuffer
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/** 100% offline QR scanner powered by CameraX + ZXing (zero Google Play Services). */
@kotlin.OptIn(ExperimentalMaterial3Api::class)
@Composable
fun QrScanScreen(
    onScanned: (String) -> Unit,
    onBack: () -> Unit,
) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    var hasPermission by remember {
        mutableStateOf(
            ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) ==
                PackageManager.PERMISSION_GRANTED,
        )
    }
    val scannedOnce = remember { AtomicBoolean(false) }
    val analysisExecutor = remember { Executors.newSingleThreadExecutor() }
    val providerHolder = remember { arrayOfNulls<ProcessCameraProvider>(1) }

    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        hasPermission = granted
    }
    LaunchedEffect(Unit) {
        if (!hasPermission) launcher.launch(Manifest.permission.CAMERA)
    }

    DisposableEffect(Unit) {
        onDispose {
            runCatching { providerHolder[0]?.unbindAll() }
            analysisExecutor.shutdown()
        }
    }

    Scaffold(
        containerColor = Color.Black,
        topBar = {
            TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = Color.Black.copy(alpha = 0.65f),
                    titleContentColor = Color.White,
                    navigationIconContentColor = Color.White,
                ),
                title = { Text("扫描电脑端二维码") },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
                    }
                },
            )
        },
    ) { padding ->
        Box(modifier = Modifier.fillMaxSize().padding(padding), contentAlignment = Alignment.Center) {
            if (!hasPermission) {
                Text("需要相机权限以扫描配对二维码", color = Color.White)
            } else {
                AndroidView(
                    modifier = Modifier.fillMaxSize(),
                    factory = { ctx ->
                        val previewView = PreviewView(ctx)
                        val reader = createQrReader()
                        var boundCamera: Camera? = null

                        previewView.setOnTouchListener { view, event ->
                            if (event.action == MotionEvent.ACTION_UP) {
                                val cam = boundCamera
                                if (cam != null) {
                                    val point = previewView.meteringPointFactory.createPoint(event.x, event.y)
                                    val action = FocusMeteringAction.Builder(point)
                                        .setAutoCancelDuration(3, TimeUnit.SECONDS)
                                        .build()
                                    runCatching { cam.cameraControl.startFocusAndMetering(action) }
                                }
                                view.performClick()
                            }
                            true
                        }

                        val resolutionSelector = ResolutionSelector.Builder()
                            .setResolutionStrategy(
                                ResolutionStrategy(
                                    Size(1280, 720),
                                    ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER,
                                ),
                            )
                            .build()

                        val future = ProcessCameraProvider.getInstance(ctx)
                        future.addListener({
                            val provider = future.get()
                            providerHolder[0] = provider
                            val preview = Preview.Builder().build().also {
                                it.surfaceProvider = previewView.surfaceProvider
                            }
                            val analysis = ImageAnalysis.Builder()
                                .setResolutionSelector(resolutionSelector)
                                .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                                .build()
                            analysis.setAnalyzer(analysisExecutor) { imageProxy ->
                                try {
                                    if (scannedOnce.get()) return@setAnalyzer
                                    val result = decodeQr(reader, imageProxy)
                                    if (result != null && isPairingText(result) && scannedOnce.compareAndSet(false, true)) {
                                        previewView.post { onScanned(result) }
                                    }
                                } finally {
                                    imageProxy.close()
                                }
                            }
                            runCatching {
                                provider.unbindAll()
                                val cam = provider.bindToLifecycle(
                                    lifecycleOwner,
                                    CameraSelector.DEFAULT_BACK_CAMERA,
                                    preview,
                                    analysis,
                                )
                                boundCamera = cam
                                previewView.post {
                                    val center = previewView.meteringPointFactory.createPoint(
                                        previewView.width / 2f,
                                        previewView.height / 2f,
                                    )
                                    val action = FocusMeteringAction.Builder(center)
                                        .setAutoCancelDuration(3, TimeUnit.SECONDS)
                                        .build()
                                    runCatching { cam.cameraControl.startFocusAndMetering(action) }
                                }
                            }
                        }, ContextCompat.getMainExecutor(ctx))
                        previewView
                    },
                )
                ScannerOverlay(accent = MaterialTheme.colorScheme.primary)
            }
        }
    }
}

private fun isPairingText(text: String): Boolean {
    val t = text.trimStart()
    return t.startsWith("pidesk://pair") || t.startsWith("{")
}

internal fun createQrReader(): MultiFormatReader = MultiFormatReader().apply {
    setHints(
        mapOf(
            DecodeHintType.POSSIBLE_FORMATS to listOf(BarcodeFormat.QR_CODE),
            DecodeHintType.TRY_HARDER to true,
            DecodeHintType.CHARACTER_SET to "UTF-8",
        ),
    )
}

/**
 * Extracts a tightly packed W×H luminance plane from a CameraX YUV_420_888 Y
 * buffer, honoring hardware `rowStride` and `pixelStride` padding without
 * reading past `buffer.limit()` on the final row.
 */
internal fun extractLuminance(
    buffer: ByteBuffer,
    width: Int,
    height: Int,
    rowStride: Int,
    pixelStride: Int,
): ByteArray {
    val src = buffer.duplicate()
    val limit = src.limit()
    val out = ByteArray(width * height)
    if (pixelStride == 1 && rowStride == width && limit >= out.size) {
        src.position(0)
        src.get(out, 0, out.size)
        return out
    }
    var dst = 0
    for (y in 0 until height) {
        val rowStart = y * rowStride
        if (pixelStride == 1) {
            if (rowStart >= limit) break
            val available = (limit - rowStart).coerceAtLeast(0).coerceAtMost(width)
            src.position(rowStart)
            src.get(out, dst, available)
        } else {
            for (x in 0 until width) {
                val idx = rowStart + x * pixelStride
                if (idx >= limit) break
                out[dst + x] = src.get(idx)
            }
        }
        dst += width
    }
    return out
}

internal fun decodeQrFromLuminance(
    reader: MultiFormatReader,
    luma: ByteArray,
    width: Int,
    height: Int,
): String? {
    fun tryDecode(source: PlanarYUVLuminanceSource): String? {
        return runCatching {
            reader.decodeWithState(BinaryBitmap(HybridBinarizer(source))).text
        }.getOrNull().also { reader.reset() }
            ?: runCatching {
                reader.decodeWithState(BinaryBitmap(GlobalHistogramBinarizer(source))).text
            }.getOrNull().also { reader.reset() }
    }

    val full = PlanarYUVLuminanceSource(luma, width, height, 0, 0, width, height, false)
    tryDecode(full)?.let { return it }

    val cropSide = (minOf(width, height) * 7) / 10
    if (cropSide > 32 && cropSide < minOf(width, height)) {
        val left = (width - cropSide) / 2
        val top = (height - cropSide) / 2
        val cropped = PlanarYUVLuminanceSource(luma, width, height, left, top, cropSide, cropSide, false)
        tryDecode(cropped)?.let { return it }
    }
    return null
}

@OptIn(ExperimentalGetImage::class)
private fun decodeQr(reader: MultiFormatReader, proxy: ImageProxy): String? {
    val plane = proxy.planes.firstOrNull() ?: return null
    val luma = extractLuminance(
        buffer = plane.buffer,
        width = proxy.width,
        height = proxy.height,
        rowStride = plane.rowStride,
        pixelStride = plane.pixelStride,
    )
    return decodeQrFromLuminance(reader, luma, proxy.width, proxy.height)
}

@Composable
private fun ScannerOverlay(accent: Color) {
    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        Canvas(modifier = Modifier.fillMaxSize()) {
            val boxSize = 240.dp.toPx().coerceAtMost(size.minDimension * 0.72f)
            val left = (size.width - boxSize) / 2f
            val top = (size.height - boxSize) / 2f - 28.dp.toPx()
            val radius = 20.dp.toPx()
            val cutout = Path().apply {
                addRoundRect(
                    RoundRect(
                        rect = Rect(Offset(left, top), androidx.compose.ui.geometry.Size(boxSize, boxSize)),
                        cornerRadius = CornerRadius(radius, radius),
                    ),
                )
            }
            clipPath(cutout, clipOp = ClipOp.Difference) {
                drawRect(Color.Black.copy(alpha = 0.56f))
            }
            val bracket = 28.dp.toPx()
            val stroke = 3.5.dp.toPx()
            val right = left + boxSize
            val bottom = top + boxSize
            // Four crisp corner brackets matching PiDesk accent blue.
            drawLine(accent, Offset(left, top + bracket), Offset(left, top + radius * 0.4f), stroke, StrokeCap.Round)
            drawLine(accent, Offset(left + radius * 0.4f, top), Offset(left + bracket, top), stroke, StrokeCap.Round)
            drawLine(accent, Offset(right - bracket, top), Offset(right - radius * 0.4f, top), stroke, StrokeCap.Round)
            drawLine(accent, Offset(right, top + radius * 0.4f), Offset(right, top + bracket), stroke, StrokeCap.Round)
            drawLine(accent, Offset(left, bottom - bracket), Offset(left, bottom - radius * 0.4f), stroke, StrokeCap.Round)
            drawLine(accent, Offset(left + radius * 0.4f, bottom), Offset(left + bracket, bottom), stroke, StrokeCap.Round)
            drawLine(accent, Offset(right - bracket, bottom), Offset(right - radius * 0.4f, bottom), stroke, StrokeCap.Round)
            drawLine(accent, Offset(right, bottom - radius * 0.4f), Offset(right, bottom - bracket), stroke, StrokeCap.Round)
        }
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Spacer(Modifier.height(250.dp))
            Surface(
                shape = RoundedCornerShape(999.dp),
                color = Color.Black.copy(alpha = 0.65f),
            ) {
                Text(
                    "将电脑端配对二维码放入框内，轻触屏幕对焦",
                    style = MaterialTheme.typography.bodySmall,
                    color = Color.White,
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                )
            }
        }
    }
}
