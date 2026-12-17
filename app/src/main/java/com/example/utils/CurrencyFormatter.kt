package com.example.utils

import java.text.DecimalFormat
import java.text.DecimalFormatSymbols
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale

object CurrencyFormatter {
    private val enSymbols = DecimalFormatSymbols(Locale.US)
    private val decimalFormatTl = ThreadLocal.withInitial { DecimalFormat("#,##0.##", enSymbols) }
    private val twoDecimalFormatTl = ThreadLocal.withInitial { DecimalFormat("#,##0.00", enSymbols) }

    fun formatBdt(amount: Double, showDecimals: Boolean = false): String {
        val safe = if (amount.isNaN() || amount.isInfinite()) 0.0 else amount
        val formatter = if (showDecimals || (safe % 1.0 != 0.0)) {
            twoDecimalFormatTl.get()!!
        } else {
            decimalFormatTl.get()!!
        }
        return "৳ ${formatter.format(safe)}"
    }

    fun formatNumber(value: Int): String = decimalFormatTl.get()!!.format(value)

    fun formatNumber(value: Double): String = decimalFormatTl.get()!!.format(value)
}

object DateTimeUtils {
    private val bnLocale = Locale.forLanguageTag("bn-BD")
    private val dateTimeBnTl = ThreadLocal.withInitial { SimpleDateFormat("dd MMM yyyy, hh:mm a", bnLocale) }
    private val dateTimeEnTl = ThreadLocal.withInitial { SimpleDateFormat("dd MMM yyyy, hh:mm a", Locale.ENGLISH) }
    private val dateBnTl = ThreadLocal.withInitial { SimpleDateFormat("dd MMM yyyy", bnLocale) }
    private val dateEnTl = ThreadLocal.withInitial { SimpleDateFormat("dd MMM yyyy", Locale.ENGLISH) }
    private val timeBnTl = ThreadLocal.withInitial { SimpleDateFormat("hh:mm a", bnLocale) }
    private val timeEnTl = ThreadLocal.withInitial { SimpleDateFormat("hh:mm a", Locale.ENGLISH) }
    private val shortDateEnTl = ThreadLocal.withInitial { SimpleDateFormat("dd/MM", Locale.ENGLISH) }
    private val invoiceTsTl = ThreadLocal.withInitial { SimpleDateFormat("yyMMdd-HHmmss", Locale.US) }

    fun formatDateTime(timestamp: Long, language: AppLanguage): String {
        val sdf = if (language == AppLanguage.BANGLA) dateTimeBnTl.get()!! else dateTimeEnTl.get()!!
        return sdf.format(Date(timestamp))
    }

    fun formatDate(timestamp: Long, language: AppLanguage): String {
        val sdf = if (language == AppLanguage.BANGLA) dateBnTl.get()!! else dateEnTl.get()!!
        return sdf.format(Date(timestamp))
    }

    fun formatTime(timestamp: Long, language: AppLanguage): String {
        val sdf = if (language == AppLanguage.BANGLA) timeBnTl.get()!! else timeEnTl.get()!!
        return sdf.format(Date(timestamp))
    }

    fun formatShortDate(timestamp: Long): String {
        return shortDateEnTl.get()!!.format(Date(timestamp))
    }

    fun startOfToday(): Long {
        val cal = Calendar.getInstance()
        cal.set(Calendar.HOUR_OF_DAY, 0)
        cal.set(Calendar.MINUTE, 0)
        cal.set(Calendar.SECOND, 0)
        cal.set(Calendar.MILLISECOND, 0)
        return cal.timeInMillis
    }

    fun endOfToday(): Long {
        val cal = Calendar.getInstance()
        cal.set(Calendar.HOUR_OF_DAY, 23)
        cal.set(Calendar.MINUTE, 59)
        cal.set(Calendar.SECOND, 59)
        cal.set(Calendar.MILLISECOND, 999)
        return cal.timeInMillis
    }

    fun daysAgoStart(days: Int): Long {
        val cal = Calendar.getInstance()
        cal.add(Calendar.DAY_OF_YEAR, -days)
        cal.set(Calendar.HOUR_OF_DAY, 0)
        cal.set(Calendar.MINUTE, 0)
        cal.set(Calendar.SECOND, 0)
        cal.set(Calendar.MILLISECOND, 0)
        return cal.timeInMillis
    }

    fun startOfMonth(): Long {
        val cal = Calendar.getInstance()
        cal.set(Calendar.DAY_OF_MONTH, 1)
        cal.set(Calendar.HOUR_OF_DAY, 0)
        cal.set(Calendar.MINUTE, 0)
        cal.set(Calendar.SECOND, 0)
        cal.set(Calendar.MILLISECOND, 0)
        return cal.timeInMillis
    }

    fun generateInvoiceNumber(): String {
        val suffix = (10..99).random()
        return "INV-${invoiceTsTl.get()!!.format(Date())}-$suffix"
    }
}
