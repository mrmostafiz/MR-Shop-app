package com.example.ui.accounts

import android.app.PendingIntent
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CloudUpload
import androidx.compose.material.icons.filled.DateRange
import androidx.compose.material.icons.filled.PictureAsPdf
import androidx.compose.material.icons.filled.Print
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.DateRangePicker
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberDateRangePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.fragment.app.FragmentActivity
import com.example.data.entities.ExpenseEntity
import com.example.data.entities.ProductEntity
import com.example.data.entities.SaleEntity
import com.example.data.entities.StockMovementEntity
import com.example.domain.models.AuditReportData
import com.example.domain.models.AuditReportHelper
import com.example.domain.models.SyncSummary
import com.example.ui.components.MrShopYellowHeader
import com.example.ui.theme.BrandYellowSoft
import com.example.ui.theme.ExpenseCoral
import com.example.ui.theme.NavyInk
import com.example.ui.theme.PrimaryBlue
import com.example.ui.theme.PrimaryBlueContainer
import com.example.ui.theme.ProfitEmerald
import com.example.utils.AppLanguage
import com.example.utils.CurrencyFormatter
import com.example.utils.DateTimeUtils
import com.example.utils.LocalAppLanguage
import com.example.utils.LocalAppStrings
import com.example.utils.PdfAndExportHelper
import com.example.utils.ShopSettingsState
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AuditScreen(
    settings: ShopSettingsState,
    products: List<ProductEntity>,
    sales: List<SaleEntity>,
    stockMovements: List<StockMovementEntity>,
    expenses: List<ExpenseEntity>,
    isOnline: Boolean,
    syncSummary: SyncSummary,
    unreadNotices: Int,
    canViewProfit: Boolean,
    isBackingUpToDrive: Boolean,
    driveActionMessage: String?,
    onToggleLanguage: () -> Unit,
    onSyncNow: () -> Unit,
    onNoticesClick: () -> Unit,
    onSyncMonthlyAuditDrive: ((PendingIntent) -> Unit) -> Unit,
    onDriveConsentResult: (FragmentActivity, android.content.Intent?) -> Unit,
    onBack: () -> Unit
) {
    BackHandler { onBack() }

    val context = LocalContext.current
    val activity = context as? FragmentActivity
    val strings = LocalAppStrings.current
    val language = LocalAppLanguage.current
    val scope = rememberCoroutineScope()

    var useCustomRange by remember { mutableStateOf(false) }
    var showDatePicker by remember { mutableStateOf(false) }
    var isPdfBusy by remember { mutableStateOf(false) }
    val defaultEnd = remember { DateTimeUtils.endOfToday() }
    val defaultStart = remember { DateTimeUtils.daysAgoStart(29) }
    var customStartMs by remember { mutableStateOf(defaultStart) }
    var customEndMs by remember { mutableStateOf(defaultEnd) }

    val rangeStart = if (useCustomRange) customStartMs else defaultStart
    val rangeEnd = if (useCustomRange) customEndMs else defaultEnd

    val audit by produceState(
        initialValue = AuditReportData(
            startMs = rangeStart,
            endMs = rangeEnd,
            stockedRows = emptyList(),
            totalStockUnits = 0,
            totalStockPurchaseValue = 0.0,
            totalSales = 0.0,
            totalPurchases = 0.0,
            totalExpenses = 0.0,
            grossProfit = 0.0,
            netProfit = 0.0,
            salesCount = 0
        ),
        products, sales, stockMovements, expenses, rangeStart, rangeEnd
    ) {
        value = withContext(Dispatchers.Default) {
            AuditReportHelper.compute(
                products = products,
                sales = sales,
                stockMovements = stockMovements,
                expenses = expenses,
                startMs = rangeStart,
                endMs = rangeEnd
            )
        }
    }

    val consentLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.StartIntentSenderForResult()
    ) { res ->
        if (activity != null) {
            onDriveConsentResult(activity, res.data)
        }
    }

    suspend fun exportAuditPdfFile(): File = withContext(Dispatchers.IO) {
        PdfAndExportHelper.generateAuditReportPdf(
            context = context,
            fileName = "Audit_Report_${System.currentTimeMillis()}",
            settings = settings,
            language = language,
            audit = audit,
            canViewProfit = canViewProfit
        )
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
    ) {
        MrShopYellowHeader(
            title = strings.auditTitle,
            subtitle = "${DateTimeUtils.formatDate(rangeStart, language)} — ${DateTimeUtils.formatDate(rangeEnd, language)}",
            isOnline = isOnline,
            syncSummary = syncSummary,
            unreadNotices = unreadNotices,
            onBack = onBack,
            onToggleLanguage = onToggleLanguage,
            onSyncClick = onSyncNow,
            onNoticesClick = onNoticesClick
        )

        LazyColumn(
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
            modifier = Modifier.fillMaxSize()
        ) {
            // Period Filter Row: Last 1 Month / Custom Date-to-Date
            item {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier.horizontalScroll(rememberScrollState())
                ) {
                    FilterChip(
                        selected = !useCustomRange,
                        onClick = { useCustomRange = false },
                        label = { Text(strings.last1Month) },
                        modifier = Modifier.testTag("audit_last_1_month_chip")
                    )
                    FilterChip(
                        selected = useCustomRange,
                        onClick = { showDatePicker = true },
                        leadingIcon = { Icon(Icons.Default.DateRange, contentDescription = null, modifier = Modifier.size(16.dp)) },
                        label = {
                            Text(
                                if (useCustomRange) {
                                    "${DateTimeUtils.formatDate(customStartMs, language)} - ${DateTimeUtils.formatDate(customEndMs, language)}"
                                } else {
                                    strings.dateToDate
                                }
                            )
                        },
                        modifier = Modifier.testTag("audit_date_range_chip")
                    )
                }
            }

            // PDF Export & Monthly Drive Upload Actions
            item(key = "audit_actions", contentType = "actions") {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                    Button(
                        enabled = !isPdfBusy,
                        onClick = {
                            if (isPdfBusy) return@Button
                            isPdfBusy = true
                            scope.launch {
                                try {
                                    runCatching {
                                        val file = exportAuditPdfFile()
                                        PdfAndExportHelper.shareFile(context, file, "application/pdf")
                                    }.onFailure { err ->
                                        Toast.makeText(context, err.message ?: "PDF export failed", Toast.LENGTH_SHORT).show()
                                    }
                                } finally {
                                    isPdfBusy = false
                                }
                            }
                        },
                        colors = ButtonDefaults.buttonColors(containerColor = PrimaryBlue),
                        modifier = Modifier
                            .weight(1f)
                            .testTag("audit_download_pdf_button")
                    ) {
                        if (isPdfBusy) {
                            CircularProgressIndicator(strokeWidth = 2.dp, color = Color.White, modifier = Modifier.size(16.dp))
                        } else {
                            Icon(Icons.Default.PictureAsPdf, contentDescription = null, modifier = Modifier.size(16.dp))
                        }
                        Spacer(modifier = Modifier.width(6.dp))
                        Text(strings.downloadAuditPdf, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    OutlinedButton(
                        enabled = !isPdfBusy,
                        onClick = {
                            if (isPdfBusy) return@OutlinedButton
                            isPdfBusy = true
                            scope.launch {
                                try {
                                    runCatching {
                                        val file = exportAuditPdfFile()
                                        PdfAndExportHelper.printPdfFile(context, file, "MR_Shop_Audit")
                                    }.onFailure { err ->
                                        Toast.makeText(context, err.message ?: "Print failed", Toast.LENGTH_SHORT).show()
                                    }
                                } finally {
                                    isPdfBusy = false
                                }
                            }
                        },
                        modifier = Modifier.testTag("audit_print_pdf_button")
                    ) {
                        Icon(Icons.Default.Print, contentDescription = strings.downloadAuditPdf, modifier = Modifier.size(18.dp))
                    }
                }
            }

            if (settings.driveConnectedEmail.isNotBlank()) {
                item {
                    OutlinedButton(
                        onClick = {
                            onSyncMonthlyAuditDrive { pendingIntent ->
                                consentLauncher.launch(IntentSenderRequest.Builder(pendingIntent.intentSender).build())
                            }
                        },
                        enabled = !isBackingUpToDrive && isOnline,
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("audit_sync_monthly_drive_button")
                    ) {
                        if (isBackingUpToDrive) {
                            CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp)
                            Spacer(modifier = Modifier.width(8.dp))
                        } else {
                            Icon(Icons.Default.CloudUpload, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(modifier = Modifier.width(6.dp))
                        }
                        Text(strings.uploadMonthlyAuditDrive, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    if (!driveActionMessage.isNullOrBlank()) {
                        Spacer(modifier = Modifier.height(6.dp))
                        ToastBannerText(driveActionMessage)
                    }
                }
            }

            // Stocked Products Valuation Table (ONLY products with currentStock > 0)
            item {
                Card(
                    shape = RoundedCornerShape(16.dp),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                    elevation = CardDefaults.cardElevation(defaultElevation = 2.dp)
                ) {
                    Column(modifier = Modifier.fillMaxWidth()) {
                        Surface(
                            color = PrimaryBlueContainer,
                            shape = RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp)
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 12.dp, vertical = 10.dp)
                            ) {
                                Text(
                                    text = strings.stockedProductsCol,
                                    style = MaterialTheme.typography.labelMedium,
                                    fontWeight = FontWeight.Bold,
                                    color = NavyInk,
                                    modifier = Modifier.weight(1.35f)
                                )
                                Text(
                                    text = strings.purchasePriceCol,
                                    style = MaterialTheme.typography.labelMedium,
                                    fontWeight = FontWeight.Bold,
                                    color = NavyInk,
                                    textAlign = TextAlign.End,
                                    modifier = Modifier.weight(0.8f)
                                )
                                Text(
                                    text = strings.totalCostCol,
                                    style = MaterialTheme.typography.labelMedium,
                                    fontWeight = FontWeight.Bold,
                                    color = NavyInk,
                                    textAlign = TextAlign.End,
                                    modifier = Modifier.weight(0.95f)
                                )
                            }
                        }

                        if (audit.stockedRows.isEmpty()) {
                            Text(
                                text = strings.noStockedProductsMsg,
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.padding(16.dp)
                            )
                        }
                    }
                }
            }

            if (audit.stockedRows.isNotEmpty()) {
                items(
                    items = audit.stockedRows,
                    key = { it.productUuid },
                    contentType = { "audit_stock_row" }
                ) { row ->
                    Card(
                        shape = RoundedCornerShape(10.dp),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 12.dp, vertical = 10.dp)
                        ) {
                            Column(modifier = Modifier.weight(1.35f)) {
                                Text(
                                    text = row.productName,
                                    style = MaterialTheme.typography.bodyMedium,
                                    fontWeight = FontWeight.SemiBold,
                                    maxLines = 2,
                                    overflow = TextOverflow.Ellipsis
                                )
                                val qtyText = if (language == AppLanguage.BANGLA) "${row.stockedQty} পিস" else "${row.stockedQty} pcs"
                                Text(
                                    text = if (row.sku.isNotBlank()) "$qtyText • ${row.sku}" else qtyText,
                                    style = MaterialTheme.typography.labelSmall,
                                    color = PrimaryBlue
                                )
                            }
                            Text(
                                text = CurrencyFormatter.formatBdt(row.purchasePrice),
                                style = MaterialTheme.typography.bodySmall,
                                textAlign = TextAlign.End,
                                modifier = Modifier.weight(0.8f)
                            )
                            Text(
                                text = CurrencyFormatter.formatBdt(row.linePurchaseTotal),
                                style = MaterialTheme.typography.bodyMedium,
                                fontWeight = FontWeight.Bold,
                                color = NavyInk,
                                textAlign = TextAlign.End,
                                modifier = Modifier.weight(0.95f)
                            )
                        }
                    }
                }

                // Bottom Total Row
                item {
                    Surface(
                        color = BrandYellowSoft,
                        shape = RoundedCornerShape(14.dp),
                        shadowElevation = 1.dp,
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 12.dp, vertical = 12.dp)
                        ) {
                            val totalUnitText = if (language == AppLanguage.BANGLA) {
                                "${strings.stockedTotalRowLabel} (${audit.totalStockUnits} পিস)"
                            } else {
                                "${strings.stockedTotalRowLabel} (${audit.totalStockUnits} pcs)"
                            }
                            Text(
                                text = totalUnitText,
                                style = MaterialTheme.typography.titleSmall,
                                fontWeight = FontWeight.Bold,
                                color = NavyInk,
                                modifier = Modifier.weight(1.8f)
                            )
                            Text(
                                text = CurrencyFormatter.formatBdt(audit.totalStockPurchaseValue),
                                style = MaterialTheme.typography.titleMedium,
                                fontWeight = FontWeight.ExtraBold,
                                color = NavyInk,
                                textAlign = TextAlign.End,
                                modifier = Modifier.weight(1.2f)
                            )
                        }
                    }
                }
            }

            // Period Financial Summary Card: Total Sales, Total Purchase, Expenses & Total Profit
            item {
                Card(
                    shape = RoundedCornerShape(16.dp),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                    elevation = CardDefaults.cardElevation(defaultElevation = 2.dp),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Column(
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(16.dp)
                    ) {
                        Text(
                            text = if (language == AppLanguage.BANGLA) "নির্ধারিত সময়ের মোট হিসাব" else "Selected Period Totals",
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.Bold
                        )
                        AuditSummaryRow(
                            label = "${strings.totalSalesLabel} (${audit.salesCount})",
                            value = CurrencyFormatter.formatBdt(audit.totalSales),
                            valueColor = PrimaryBlue
                        )
                        HorizontalDivider()
                        AuditSummaryRow(
                            label = strings.totalPurchaseLabel,
                            value = CurrencyFormatter.formatBdt(audit.totalPurchases),
                            valueColor = MaterialTheme.colorScheme.onSurface
                        )
                        if (canViewProfit) {
                            HorizontalDivider()
                            AuditSummaryRow(
                                label = strings.expensesLabel,
                                value = CurrencyFormatter.formatBdt(audit.totalExpenses),
                                valueColor = ExpenseCoral
                            )
                            HorizontalDivider()
                            AuditSummaryRow(
                                label = if (language == AppLanguage.BANGLA) "মোট গ্রস লাভ" else "Gross Profit",
                                value = CurrencyFormatter.formatBdt(audit.grossProfit),
                                valueColor = ProfitEmerald
                            )
                            HorizontalDivider()
                            AuditSummaryRow(
                                label = strings.totalProfitLabel,
                                value = CurrencyFormatter.formatBdt(audit.netProfit),
                                valueColor = if (audit.netProfit >= 0) ProfitEmerald else ExpenseCoral
                            )
                        }
                    }
                }
            }
        }
    }

    if (showDatePicker) {
        val initialUtcStart = remember(customStartMs) { localMsToUtcMidnight(customStartMs) }
        val initialUtcEnd = remember(customEndMs) { localMsToUtcMidnight(customEndMs) }
        val state = rememberDateRangePickerState(
            initialSelectedStartDateMillis = initialUtcStart,
            initialSelectedEndDateMillis = initialUtcEnd
        )
        DatePickerDialog(
            onDismissRequest = { showDatePicker = false },
            confirmButton = {
                TextButton(
                    onClick = {
                        val s = state.selectedStartDateMillis
                        val e = state.selectedEndDateMillis ?: s
                        if (s != null && e != null) {
                            customStartMs = utcMidnightToLocalDayBoundary(s, endOfDay = false)
                            customEndMs = utcMidnightToLocalDayBoundary(e, endOfDay = true)
                            useCustomRange = true
                        }
                        showDatePicker = false
                    }
                ) { Text(strings.confirm) }
            },
            dismissButton = {
                TextButton(onClick = { showDatePicker = false }) { Text(strings.cancel) }
            }
        ) {
            DateRangePicker(state = state, modifier = Modifier.height(420.dp))
        }
    }
}

private fun localMsToUtcMidnight(localMs: Long): Long {
    val localCal = java.util.Calendar.getInstance().apply { timeInMillis = localMs }
    return java.util.Calendar.getInstance(java.util.TimeZone.getTimeZone("UTC")).apply {
        clear()
        set(
            localCal.get(java.util.Calendar.YEAR),
            localCal.get(java.util.Calendar.MONTH),
            localCal.get(java.util.Calendar.DAY_OF_MONTH),
            0,
            0,
            0
        )
    }.timeInMillis
}

private fun utcMidnightToLocalDayBoundary(utcMs: Long, endOfDay: Boolean): Long {
    val utcCal = java.util.Calendar.getInstance(java.util.TimeZone.getTimeZone("UTC")).apply {
        timeInMillis = utcMs
    }
    return java.util.Calendar.getInstance().apply {
        set(java.util.Calendar.YEAR, utcCal.get(java.util.Calendar.YEAR))
        set(java.util.Calendar.MONTH, utcCal.get(java.util.Calendar.MONTH))
        set(java.util.Calendar.DAY_OF_MONTH, utcCal.get(java.util.Calendar.DAY_OF_MONTH))
        set(java.util.Calendar.HOUR_OF_DAY, if (endOfDay) 23 else 0)
        set(java.util.Calendar.MINUTE, if (endOfDay) 59 else 0)
        set(java.util.Calendar.SECOND, if (endOfDay) 59 else 0)
        set(java.util.Calendar.MILLISECOND, if (endOfDay) 999 else 0)
    }.timeInMillis
}

@Composable
private fun AuditSummaryRow(
    label: String,
    value: String,
    valueColor: Color
) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
        modifier = Modifier.fillMaxWidth()
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.bodyMedium,
            fontWeight = FontWeight.Medium
        )
        Text(
            text = value,
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.Bold,
            color = valueColor
        )
    }
}

@Composable
private fun ToastBannerText(msg: String) {
    Surface(
        color = BrandYellowSoft,
        shape = RoundedCornerShape(10.dp),
        modifier = Modifier.fillMaxWidth()
    ) {
        Text(
            text = msg,
            style = MaterialTheme.typography.bodySmall,
            color = NavyInk,
            modifier = Modifier.padding(10.dp)
        )
    }
}
