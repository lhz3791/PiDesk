package dev.pidesk.mobile.ui.session

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream

class RemoteDownloadTest {
    private fun part(size: Long, data: String, modified: Long = 1) = buildJsonObject {
        put("size", size)
        put("modified", modified)
        put("data", data)
    }

    @Test
    fun distinguishesPhoneLinksFromHostFiles() {
        for (url in listOf("HTTPS://example.org/file.zip", "http://example.org", "mailto:a@example.org")) {
            assertTrue(isExternalLink(url))
        }
        for (path in listOf("/mnt/data/结果.zip", "D:\\project\\结果.zip")) {
            assertFalse(isExternalLink(path))
            assertEquals("结果.zip", downloadName(path))
        }
        assertFalse(isExternalLink("javascript:alert(1)"))
        assertFalse(isExternalLink("intent://example.org"))
    }

    @Test
    fun writesOriginalBinaryBytesAndRequestsOnlyTheNextOffset() = runTest {
        val offsets = mutableListOf<Long>()
        val download = RemoteDownload { offset ->
            offsets.add(offset)
            if (offset == 0L) part(5, "AP8q") else part(5, "AQI=")
        }
        val output = ByteArrayOutputStream()
        download.write(download.first(), output)
        assertEquals(listOf(0L, 3L), offsets)
        assertArrayEquals(byteArrayOf(0, -1, 42, 1, 2), output.toByteArray())
    }

    @Test
    fun acceptsEmptyFilesAndRejectsChangedOrIncompleteChunks() = runTest {
        val empty = RemoteDownload { part(0, "") }
        val output = ByteArrayOutputStream()
        empty.write(empty.first(), output)
        assertEquals(0, output.size())
        for (bad in listOf(part(4, ""), part(5, "AQ=="), part(4, "AQ==", 2), part(4, "AQI="))) {
            val download = RemoteDownload { if (it == 0L) part(4, "AP8q") else bad }
            assertTrue(runCatching { download.write(download.first(), ByteArrayOutputStream()) }.isFailure)
        }
    }
}
