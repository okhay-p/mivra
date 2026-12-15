# Keep kotlinx.serialization generated serializers.
-keepattributes *Annotation*, InnerClasses
-dontnote kotlinx.serialization.AnnotationsKt
-keepclassmembers class kotlinx.serialization.json.** {
    *** Companion;
}
-keepclasseswithmembers class kotlinx.serialization.json.** {
    kotlinx.serialization.KSerializer serializer(...);
}
-keep,includedescriptorclasses class com.okhayp.mivra.**$$serializer { *; }
-keepclassmembers class com.okhayp.mivra.** {
    *** Companion;
}
-keepclasseswithmembers class com.okhayp.mivra.** {
    kotlinx.serialization.KSerializer serializer(...);
}
