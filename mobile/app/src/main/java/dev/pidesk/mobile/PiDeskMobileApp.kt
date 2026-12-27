package dev.pidesk.mobile

import android.app.Application
import dev.pidesk.mobile.data.HostSessionManager
import dev.pidesk.mobile.service.RemoteForegroundService

class PiDeskMobileApp : Application() {
    lateinit var sessionManager: HostSessionManager
        private set

    override fun onCreate() {
        super.onCreate()
        RemoteForegroundService.ensureChannels(this)
        sessionManager = HostSessionManager(this)
    }
}
