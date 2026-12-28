package dev.pidesk.mobile.ui.session

import android.net.Uri
import android.provider.DocumentsContract
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext
import dev.pidesk.mobile.data.HostSessionManager
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import java.io.OutputStream
import java.util.Base64

internal fun downloadName(path: String): String =
    path.substringAfterLast('/').substringAfterLast('\\').also {
        require(it.isNotBlank() && it != "." && it != ".." && it.none(Char::isISOControl))
    }

internal class RemoteDownload(private val readChunk: suspend (Long) -> JsonObject) {
    // Validate the first chunk before creating a document on the phone.
    suspend fun first(): JsonObject = readChunk(0)

    suspend fun write(first: JsonObject, output: OutputStream) {
        val size = first.getValue("size").jsonPrimitive.long
        val modified = first.getValue("modified")
        var offset = 0L
        var part = first
        while (true) {
            check(part["size"] == first["size"] && part["modified"] == modified)
            val bytes = Base64.getDecoder().decode(part.getValue("data").jsonPrimitive.content)
            check(bytes.size <= size - offset && (bytes.isNotEmpty() || offset == size))
            output.write(bytes)
            offset += bytes.size
            if (offset == size) return
            part = readChunk(offset)
        }
    }
}

@Composable
internal fun rememberDownloadFile(manager: HostSessionManager, hostId: String): suspend (String) -> Boolean {
    val resolver = LocalContext.current.contentResolver
    val picker = remember { DocumentPicker() }
    val launcher = rememberLauncherForActivityResult(
        ActivityResultContracts.CreateDocument("application/octet-stream"),
    ) { uri -> picker.pending?.complete(uri) }

    return { path ->
        val name = downloadName(path)
        val download = RemoteDownload { offset ->
            val args = buildJsonArray { add(path); add(offset) }
            manager.callRaw(hostId, "remote:download-chunk", args).jsonObject
        }
        val first = download.first()
        val uri = picker.choose { launcher.launch(name) }
        if (uri == null) {
            false
        } else {
            withContext(Dispatchers.IO) {
                try {
                    checkNotNull(resolver.openOutputStream(uri, "w")).use { download.write(first, it) }
                } catch (error: Throwable) {
                    // CreateDocument creates a new file. Remove incomplete downloads on disconnect.
                    runCatching { DocumentsContract.deleteDocument(resolver, uri) }
                    throw error
                }
            }
            true
        }
    }
}

private class DocumentPicker {
    var pending: CompletableDeferred<Uri?>? = null

    suspend fun choose(launch: () -> Unit): Uri? {
        check(pending == null)
        val result = CompletableDeferred<Uri?>()
        pending = result
        return try {
            launch()
            result.await()
        } finally {
            pending = null
        }
    }
}
