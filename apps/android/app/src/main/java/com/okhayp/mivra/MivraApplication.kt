package com.okhayp.mivra

import android.app.Application
import ru.noties.jlatexmath.JLatexMathAndroid

class MivraApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        JLatexMathAndroid.init(this)
    }
}
