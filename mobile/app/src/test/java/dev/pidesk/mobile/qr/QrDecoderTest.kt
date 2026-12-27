package dev.pidesk.mobile.qr

import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel
import dev.pidesk.mobile.crypto.RemoteCrypto
import dev.pidesk.mobile.protocol.PairingPayload
import dev.pidesk.mobile.ui.qr.createQrReader
import dev.pidesk.mobile.ui.qr.decodeQrFromLuminance
import dev.pidesk.mobile.ui.qr.extractLuminance
import org.junit.Assert.assertEquals
import org.junit.Test
import java.nio.ByteBuffer

class QrDecoderTest {
    private fun encodeCompactUri(): String {
        val pub = RemoteCrypto.b64uEncode(ByteArray(65) { 7 })
        val code = RemoteCrypto.b64uEncode(ByteArray(32) { 9 })
        val json = """{"v":1,"i":"host-123","n":"lhz-laptop","p":"$pub","l":["192.168.110.67:39450"],"c":"$code","r":"wss://relay.example.com/ws","s":"secret-tok"}"""
        return "pidesk://pair?d=${RemoteCrypto.b64uEncode(json.toByteArray(Charsets.UTF_8))}"
    }

    @Test
    fun decodesCompactPairingQrFromStridePaddedAndShortLastRowBuffers() {
        val uri = encodeCompactUri()
        val matrix = QRCodeWriter().encode(
            uri,
            BarcodeFormat.QR_CODE,
            320,
            320,
            mapOf(
                EncodeHintType.ERROR_CORRECTION to ErrorCorrectionLevel.L,
                EncodeHintType.MARGIN to 4,
            ),
        )
        val width = matrix.width
        val height = matrix.height
        val rowStride = width + 96

        // Full padded buffer.
        val padded = ByteArray(rowStride * height) { 0xFF.toByte() }
        for (y in 0 until height) {
            for (x in 0 until width) {
                padded[y * rowStride + x] = if (matrix.get(x, y)) 0x10 else 0xF0.toByte()
            }
        }
        val luma1 = extractLuminance(ByteBuffer.wrap(padded), width, height, rowStride, 1)
        val decoded1 = decodeQrFromLuminance(createQrReader(), luma1, width, height)
        assertEquals(uri, decoded1)
        val parsed = PairingPayload.parse(decoded1!!)
        assertEquals("host-123", parsed.hostId)
        assertEquals("lhz-laptop", parsed.hostName)
        assertEquals("wss://relay.example.com/ws", parsed.relayUrl)
        assertEquals("secret-tok", parsed.relaySecret)
        assertEquals(listOf("192.168.110.67:39450"), parsed.lan)

        // Short last row buffer (real Android camera planes omit trailing row padding).
        val shortLen = rowStride * (height - 1) + width
        val shortBuf = padded.copyOf(shortLen)
        val luma2 = extractLuminance(ByteBuffer.wrap(shortBuf), width, height, rowStride, 1)
        val decoded2 = decodeQrFromLuminance(createQrReader(), luma2, width, height)
        assertEquals(uri, decoded2)
    }

    @Test
    fun parsesBothCompactAndLegacyPayloads() {
        val compactJson = """{"v":1,"i":"h1","n":"PC1","p":"pub1","l":["10.0.0.1:39450"],"c":"code1","r":"wss://r.example/ws","s":"sec1"}"""
        val compactUri = "pidesk://pair?d=${RemoteCrypto.b64uEncode(compactJson.toByteArray(Charsets.UTF_8))}"
        val p1 = PairingPayload.parse(compactUri)
        assertEquals("h1", p1.hostId)
        assertEquals("PC1", p1.hostName)
        assertEquals("pub1", p1.hostPub)
        assertEquals("code1", p1.pairCode)
        assertEquals("wss://r.example/ws", p1.relayUrl)
        assertEquals("sec1", p1.relaySecret)
        assertEquals(listOf("10.0.0.1:39450"), p1.lan)

        val legacyJson = """{"v":1,"hostId":"h2","hostName":"PC2","hostPub":"pub2","lan":["10.0.0.2:39450"],"pairCode":"code2","relayUrl":"wss://r2.example/ws","relaySecret":"sec2"}"""
        val p2 = PairingPayload.parse(legacyJson)
        assertEquals("h2", p2.hostId)
        assertEquals("PC2", p2.hostName)
        assertEquals("pub2", p2.hostPub)
        assertEquals("code2", p2.pairCode)
        assertEquals("wss://r2.example/ws", p2.relayUrl)
        assertEquals("sec2", p2.relaySecret)
        assertEquals(listOf("10.0.0.2:39450"), p2.lan)
    }
}
