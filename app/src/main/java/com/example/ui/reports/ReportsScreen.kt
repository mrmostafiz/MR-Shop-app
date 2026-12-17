package com.example.ui.reports

import androidx.activity.compose.BackHandler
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
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Download
import androidx.compose.material.icons.filled.PictureAsPdf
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
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberDateRangePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.example.data.entities.CashBookEntryEntity
import com.example.data.entities.CustomerEntity
import com.example.data.entities.ExpenseEntity
import com.example.data.entities.ProductEntity
import com.example.data.entities.SaleEntity
import com.example.data.entities.SaleItemEntity
import com.example.domain.models.InventoryAlertHelper
import com.example.domain.models.SyncSummary
import com.example.ui.components.MrShopYellowHeader
import com.example.ui.theme.DueAmber
import com.example.ui.theme.ExpenseCoral
import com.example.ui.theme.PrimaryBlue
import com.example.ui.theme.ProfitEmerald
import com.example.utils.CurrencyFormatter
import com.example.utils.DateTimeUtils
import com.example.utils.LocalAppLanguage
import com.example.utils.LocalAppStrings
import com.example.utils.PdfAndExportHelper
import com.example.utils.ShopSettingsState
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

enum class ReportType {
    DAILY_SALES,
    MONTHLY_SALES,
    EXPENSE,
    PROFIT,
    STOCK,
    PRODUCT_PROFIT,
    BEST_SELLING,
    LOW_STOCK,
    CUSTOMER_DUE,
    CASH_FLOW
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ReportsScreen(
    settings: ShopSettingsState,
    sales: List<SaleEntity>,
    saleItems: List<SaleItemEntity>,
    expenses: List<ExpenseEntity>,
    products: List<ProductEntity>,
    customers: List<CustomerEntity>,
    cashBookEntries: List<CashBookEntryEntity>,
    isOnline: Boolean,
    syncSummary: SyncSummary,
    canViewProfit: Boolean,
    onToggleLanguage: () -> Unit,
    onSyncNow: () -> Unit,
    onBack: () -> Unit
) {
    BackHandler(onBack = onBack)

    val context = LocalContext.current
    val strings = LocalAppStrings.current
    val language = LocalAppLanguage.current
    val scope = rememberCoroutineScope()

    var selectedReport by remember { mutableStateOf(ReportType.DAILY_SALES) }
    var periodKey by remember { mutableStateOf("MONTH") } // TODAY, 7D, 30D, MONTH, CUSTOM
    var customStart by remember { mutableStateOf(DateTimeUtils.daysAgoStart(29)) }
    var customEnd by remember { mutableStateOf(DateTimeUtils.endOfToday()) }
    var showRangePicker by remember { mutableStateOf(false) }
    var visibleLimit by remember { mutableIntStateOf(80) }
    var isExporting by remember { mutableStateOf(false) }

    LaunchedEffect(selectedReport, periodKey, customStart, customEnd) {
        visibleLimit = 80
    }

    val (startMs, endMs) = remember(periodKey, customStart, customEnd) {
        val end = DateTimeUtils.endOfToday()
        when (periodKey) {
            "TODAY" -> DateTimeUtils.startOfToday() to end
            "7D" -> DateTimeUtils.daysAgoStart(6) to end
            "30D" -> DateTimeUtils.daysAgoStart(29) to end
            "MONTH" -> DateTimeUtils.startOfMonth() to end
            else -> customStart to customEnd
        }
    }

    val reportData: Triple<List<String>, List<List<String>>, List<Pair<String, String>>> by produceState(
        initialValue = Triple(emptyList(), emptyList(), emptyList()),
        selectedReport, startMs, endMs, sales, saleItems, expenses, products, customers, cashBookEntries, canViewProfit, settings, language, strings
    ) {
        value = withContext(Dispatchers.Default) {
            val filteredSales = sales.filter { it.saleDate in startMs..endMs }
            val filteredSaleIds = filteredSales.map { it.id }.toSet()
            val filteredItems = saleItems.filter { it.saleId in filteredSaleIds }
            val filteredExpenses = expenses.filter { it.expenseDate in startMs..endMs }

            val totalSales = filteredSales.sumOf { it.grandTotal }
            val totalExpenses = filteredExpenses.sumOf { it.amount }
            val grossProfit = filteredSales.sumOf { it.grossProfit }
            val netProfit = grossProfit - totalExpenses

            when (selectedReport) {
                ReportType.DAILY_SALES, ReportType.MONTHLY_SALES -> {
                    val headers = listOf(strings.invoiceNo, strings.customerName, strings.grandTotal, strings.paidAmount, strings.dueAmount)
                    val rows = filteredSales.map {
                        listOf(
                            it.invoiceNumber,
                            it.customerName,
                            CurrencyFormatter.formatBdt(it.grandTotal),
                            CurrencyFormatter.formatBdt(it.paidAmount),
                            CurrencyFormatter.formatBdt(it.dueAmount)
                        )
                    }
                    val summary = listOf(
                        strings.salesLabel to CurrencyFormatter.formatBdt(totalSales),
                        strings.dueLabel to CurrencyFormatter.formatBdt(filteredSales.sumOf { it.dueAmount })
                    )
                    Triple(headers, rows, summary)
                }
                ReportType.EXPENSE -> {
                    val headers = listOf(strings.expenseTitleField, strings.expenseCategory, strings.amount, strings.dateAndTime)
                    val rows = filteredExpenses.map {
                        listOf(it.title, it.category, CurrencyFormatter.formatBdt(it.amount), DateTimeUtils.formatDate(it.expenseDate, language))
                    }
                    Triple(headers, rows, listOf(strings.expensesLabel to CurrencyFormatter.formatBdt(totalExpenses)))
                }
                ReportType.PROFIT -> {
                    val headers = listOf(strings.invoiceNo, strings.grandTotal, strings.grossProfit)
                    val rows = if (canViewProfit) {
                        filteredSales.map {
                            listOf(it.invoiceNumber, CurrencyFormatter.formatBdt(it.grandTotal), CurrencyFormatter.formatBdt(it.grossProfit))
                        }
                    } else emptyList()
                    val summary = if (canViewProfit) {
                        listOf(
                            strings.salesLabel to CurrencyFormatter.formatBdt(totalSales),
                            strings.grossProfit to CurrencyFormatter.formatBdt(grossProfit),
                            strings.expensesLabel to CurrencyFormatter.formatBdt(totalExpenses),
                            strings.netProfit to CurrencyFormatter.formatBdt(netProfit)
                        )
                    } else listOf(strings.permissionDenied to "-")
                    Triple(headers, rows, summary)
                }
                ReportType.STOCK -> {
                    val headers = listOf(strings.productName, strings.currentStock, strings.sellingPrice)
                    val rows = products.map {
                        listOf(it.name, "${it.currentStock}", CurrencyFormatter.formatBdt(it.currentStock * it.sellingPrice))
                    }
                    val qty = products.sumOf { it.currentStock.coerceAtLeast(0) }
                    val saleVal = products.sumOf { it.currentStock.coerceAtLeast(0) * it.sellingPrice }
                    Triple(headers, rows, listOf(strings.totalStockQty to "$qty", strings.stockSaleValue to CurrencyFormatter.formatBdt(saleVal)))
                }
                ReportType.PRODUCT_PROFIT -> {
                    val grouped = filteredItems.groupBy { it.productName }
                    val headers = listOf(strings.productName, strings.quantity, strings.salesLabel, strings.profitLabel)
                    val rows = if (canViewProfit) {
                        grouped.map { (name, items) ->
                            val qty = items.sumOf { (it.quantity - it.returnedQuantity).coerceAtLeast(0) }
                            val rev = items.sumOf { it.lineTotal }
                            val prof = items.sumOf { it.lineProfit }
                            listOf(name, "$qty", CurrencyFormatter.formatBdt(rev), CurrencyFormatter.formatBdt(prof))
                        }
                    } else emptyList()
                    Triple(headers, rows, listOf(strings.grossProfit to CurrencyFormatter.formatBdt(grossProfit)))
                }
                ReportType.BEST_SELLING -> {
                    val grouped = filteredItems.groupBy { it.productName }
                        .map { (name, list) -> Triple(name, list.sumOf { (it.quantity - it.returnedQuantity).coerceAtLeast(0) }, list.sumOf { it.lineTotal }) }
                        .sortedByDescending { it.second }
                    val headers = listOf(strings.productName, strings.quantity, strings.salesLabel)
                    val rows = grouped.map { listOf(it.first, "${it.second}", CurrencyFormatter.formatBdt(it.third)) }
                    Triple(headers, rows, emptyList())
                }
                ReportType.LOW_STOCK -> {
                    val lowAlerts = InventoryAlertHelper.evaluate(products, settings).items
                    val headers = listOf(strings.productName, strings.currentStock, strings.minStockAlert)
                    val rows = lowAlerts.map { listOf(it.product.name, "${it.product.currentStock}", "${it.effectiveThreshold}") }
                    Triple(headers, rows, listOf(strings.lowStockProducts to "${lowAlerts.size}"))
                }
                ReportType.CUSTOMER_DUE -> {
                    val dueList = customers.filter { it.totalDue > 0 }
                    val headers = listOf(strings.customerName, strings.phoneNumber, strings.totalDue)
                    val rows = dueList.map { listOf(it.name, it.phone, CurrencyFormatter.formatBdt(it.totalDue)) }
                    Triple(headers, rows, listOf(strings.dueLabel to CurrencyFormatter.formatBdt(dueList.sumOf { it.totalDue })))
                }
                ReportType.CASH_FLOW -> {
                    val filteredCash = cashBookEntries.filter { it.entryDate in startMs..endMs }
                    val headers = listOf(strings.description, strings.amount, strings.dateAndTime)
                    val rows = filteredCash.map {
                        listOf(it.description, "${it.entryType}: ${CurrencyFormatter.formatBdt(it.amount)}", DateTimeUtils.formatDate(it.entryDate, language))
                    }
                    val cashIn = filteredCash.filter { it.entryType == "CASH_IN" }.sumOf { it.amount }
                    val cashOut = filteredCash.filter { it.entryType == "CASH_OUT" }.sumOf { it.amount }
                    Triple(headers, rows, listOf(strings.cashIn to CurrencyFormatter.formatBdt(cashIn), strings.cashOut to CurrencyFormatter.formatBdt(cashOut)))
                }
            }
        }
    }

    val pagedRows = remember(reportData.second, visibleLimit) {
        if (reportData.second.size <= visibleLimit) reportData.second
        else reportData.second.take(visibleLimit)
    }

    val reportLabels = remember(strings) {
        mapOf(
            ReportType.DAILY_SALES to strings.dailySalesReport,
            ReportType.MONTHLY_SALES to strings.monthlySalesReport,
            ReportType.EXPENSE to strings.expenseReport,
            ReportType.PROFIT to strings.profitReport,
            ReportType.STOCK to strings.stockReport,
            ReportType.PRODUCT_PROFIT to strings.productProfitReport,
            ReportType.BEST_SELLING to strings.bestSellingReport,
            ReportType.LOW_STOCK to strings.lowStockReport,
            ReportType.CUSTOMER_DUE to strings.customerDueReport,
            ReportType.CASH_FLOW to strings.cashFlowReport
        )
    }

    val periodChips = remember(strings) {
        listOf(
            "TODAY" to strings.filterToday,
            "7D" to strings.filterLast7Days,
            "30D" to strings.filterLast30Days,
            "MONTH" to strings.filterThisMonth
        )
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
    ) {
        MrShopYellowHeader(
            title = strings.reportsTitle,
            subtitle = reportLabels[selectedReport],
            isOnline = isOnline,
            syncSummary = syncSummary,
            onBack = onBack,
            onToggleLanguage = onToggleLanguage,
            onSyncClick = onSyncNow
        )

        LazyColumn(
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
            modifier = Modifier.fillMaxSize()
        ) {
            item(key = "report_type_chips", contentType = "filter_chips") {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier.horizontalScroll(rememberScrollState())
                ) {
                    ReportType.entries.forEach { rt ->
                        if (!canViewProfit && (rt == ReportType.PROFIT || rt == ReportType.PRODUCT_PROFIT)) return@forEach
                        FilterChip(
                            selected = selectedReport == rt,
                            onClick = { selectedReport = rt },
                            label = { Text(reportLabels[rt] ?: rt.name) }
                        )
                    }
                }
            }

            item(key = "period_chips", contentType = "filter_chips") {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier.horizontalScroll(rememberScrollState())
                ) {
                    periodChips.forEach { (key, label) ->
                        FilterChip(
                            selected = periodKey == key,
                            onClick = { periodKey = key },
                            label = { Text(label) }
                        )
                    }
                    FilterChip(
                        selected = periodKey == "CUSTOM",
                        onClick = { showRangePicker = true },
                        label = { Text(strings.filterCustom) }
                    )
                }
            }

            item(key = "export_actions", contentType = "actions") {
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxWidth()) {
                    Button(
                        enabled = !isExporting,
                        onClick = {
                            if (isExporting) return@Button
                            isExporting = true
                            val title = reportLabels[selectedReport] ?: "Report"
                            val snapshot = reportData
                            val fileName = "mr_shop_${selectedReport.name.lowercase()}"
                            scope.launch {
                                try {
                                    val file = withContext(Dispatchers.IO) {
                                        PdfAndExportHelper.generateReportPdf(
                                            context = context,
                                            fileName = fileName,
                                            reportTitle = title,
                                            settings = settings,
                                            headers = snapshot.first,
                                            rows = snapshot.second,
                                            summaryLines = snapshot.third
                                        )
                                    }
                                    PdfAndExportHelper.shareFile(context, file, "application/pdf")
                                } finally {
                                    isExporting = false
                                }
                            }
                        },
                        colors = ButtonDefaults.buttonColors(containerColor = PrimaryBlue),
                        modifier = Modifier.weight(1f)
                    ) {
                        if (isExporting) {
                            CircularProgressIndicator(
                                strokeWidth = 2.dp,
                                color = MaterialTheme.colorScheme.onPrimary,
                                modifier = Modifier.size(16.dp)
                            )
                        } else {
                            Icon(Icons.Default.PictureAsPdf, contentDescription = null, modifier = Modifier.size(16.dp))
                        }
                        Spacer(modifier = Modifier.width(6.dp))
                        Text(strings.exportPdf)
                    }
                    OutlinedButton(
                        enabled = !isExporting,
                        onClick = {
                            if (isExporting) return@OutlinedButton
                            isExporting = true
                            val snapshot = reportData
                            val fileName = "mr_shop_${selectedReport.name.lowercase()}"
                            scope.launch {
                                try {
                                    val file = withContext(Dispatchers.IO) {
                                        PdfAndExportHelper.generateCsvFile(
                                            context = context,
                                            fileName = fileName,
                                            headers = snapshot.first,
                                            rows = snapshot.second
                                        )
                                    }
                                    PdfAndExportHelper.shareFile(context, file, "text/csv")
                                } finally {
                                    isExporting = false
                                }
                            }
                        },
                        modifier = Modifier.weight(1f)
                    ) {
                        Icon(Icons.Default.Download, contentDescription = null, modifier = Modifier.size(16.dp))
                        Spacer(modifier = Modifier.width(6.dp))
                        Text(strings.exportExcel)
                    }
                }
            }

            if (reportData.third.isNotEmpty()) {
                item(key = "report_summary", contentType = "summary") {
                    Card(
                        shape = RoundedCornerShape(16.dp),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)
                    ) {
                        Column(
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                            modifier = Modifier.padding(14.dp)
                        ) {
                            reportData.third.forEach { (k, v) ->
                                Row(
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    modifier = Modifier.fillMaxWidth()
                                ) {
                                    Text(k, style = MaterialTheme.typography.bodyMedium)
                                    Text(
                                        v,
                                        style = MaterialTheme.typography.titleSmall,
                                        fontWeight = FontWeight.Bold,
                                        color = when (k) {
                                            strings.expensesLabel -> ExpenseCoral
                                            strings.dueLabel -> DueAmber
                                            strings.netProfit, strings.grossProfit -> ProfitEmerald
                                            else -> PrimaryBlue
                                        }
                                    )
                                }
                            }
                        }
                    }
                }
            }

            if (reportData.second.isEmpty()) {
                item(key = "report_empty", contentType = "empty") {
                    Card(
                        shape = RoundedCornerShape(16.dp),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)
                    ) {
                        Text(
                            strings.noDataYet,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(16.dp)
                        )
                    }
                }
            } else {
                item(key = "report_table_header", contentType = "table_header") {
                    Card(
                        shape = RoundedCornerShape(12.dp),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant)
                    ) {
                        Row(
                            horizontalArrangement = Arrangement.SpaceBetween,
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 14.dp, vertical = 10.dp)
                        ) {
                            reportData.first.forEach { h ->
                                Text(
                                    h,
                                    style = MaterialTheme.typography.labelSmall,
                                    fontWeight = FontWeight.Bold,
                                    modifier = Modifier.weight(1f)
                                )
                            }
                        }
                    }
                }

                itemsIndexed(
                    items = pagedRows,
                    key = { index, _ -> "${selectedReport.name}_$index" },
                    contentType = { _, _ -> "report_row" }
                ) { _, row ->
                    Card(
                        shape = RoundedCornerShape(10.dp),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 14.dp, vertical = 10.dp)
                        ) {
                            row.forEach { cell ->
                                Text(cell, style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
                            }
                        }
                    }
                }

                if (reportData.second.size > pagedRows.size) {
                    item(key = "report_load_more", contentType = "load_more") {
                        OutlinedButton(
                            onClick = { visibleLimit += 80 },
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(vertical = 4.dp)
                        ) {
                            Text("+${minOf(80, reportData.second.size - pagedRows.size)} (${reportData.second.size - pagedRows.size} more)")
                        }
                    }
                }
            }
        }
    }

    if (showRangePicker) {
        val state = rememberDateRangePickerState()
        DatePickerDialog(
            onDismissRequest = { showRangePicker = false },
            confirmButton = {
                Button(onClick = {
                    val s = state.selectedStartDateMillis
                    val e = state.selectedEndDateMillis ?: s
                    if (s != null && e != null) {
                        customStart = s
                        customEnd = e + 24 * 60 * 60 * 1000L - 1
                        periodKey = "CUSTOM"
                    }
                    showRangePicker = false
                }) { Text(strings.confirm) }
            },
            dismissButton = { TextButton(onClick = { showRangePicker = false }) { Text(strings.cancel) } }
        ) {
            DateRangePicker(state = state, modifier = Modifier.height(440.dp))
        }
    }
}
