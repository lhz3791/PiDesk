-keepattributes *Annotation*
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
-keep class dev.pidesk.mobile.ui.session.MobileJsBridge { *; }
-keepclassmembers class kotlinx.serialization.** { *; }
-dontwarn okhttp3.**
-dontwarn okio.**
-keep class dev.pidesk.mobile.protocol.** { *; }
