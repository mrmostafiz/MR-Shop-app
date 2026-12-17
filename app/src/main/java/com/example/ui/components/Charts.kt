package com.example.ui.components

import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.BarChart
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.example.domain.models.ChartPoint
import com.example.ui.theme.BrandYellow
import com.example.ui.theme.DueAmber
import com.example.ui.theme.ExpenseCoral
import com.example.ui.theme.PrimaryBlue
import com.example.ui.theme.ProfitEmerald
import com.example.ui.theme.StockCyan
import com.example.utils.CurrencyFormatter
import com.example.utils.LocalAppStrings

private val CHART_PALETTE = listOf(
    PrimaryBlue,
    ExpenseCoral,
    ProfitEmerald,
    DueAmber,
    StockCyan,
    BrandYellow
)

@Composable
fun SalesVsExpensesChartCard(
    title: String,
    points: List<ChartPoint>,
    modifier: Modifier = Modifier
) {
    val strings = LocalAppStrings.current
    val chartState = remember(points) {
        val display = points.takeLast(7)
        val hasValues = display.any { it.sales > 0.0 || it.expenses > 0.0 }
        val maxVal = if (hasValues) {
            display.maxOf { maxOf(it.sales, it.expenses) }.coerceAtLeast(1.0)
        } else {
            1.0
        }
        Triple(hasValues, display, maxVal)
    }
    val (hasValues, displayPoints, maxVal) = chartState

    var animTarget by remember { mutableFloatStateOf(0f) }
    LaunchedEffect(displayPoints) { animTarget = 1f }
    val progress by animateFloatAsState(
        targetValue = animTarget,
        animationSpec = tween(durationMillis = 260, easing = FastOutSlowInEasing),
        label = "bar_chart_progress"
    )

    Card(
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        elevation = CardDefaults.cardElevation(defaultElevation = 2.dp),
        modifier = modifier.fillMaxWidth()
    ) {
        Column(modifier = Modifier.padding(16.dp)) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
                modifier = Modifier.fillMaxWidth()
            ) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold
                )
                Row(verticalAlignment = Alignment.CenterVertically) {
                    LegendDot(color = PrimaryBlue, label = strings.salesLabel)
                    Spacer(modifier = Modifier.width(10.dp))
                    LegendDot(color = ExpenseCoral, label = strings.expensesLabel)
                }
            }
            Spacer(modifier = Modifier.height(14.dp))
            if (displayPoints.isEmpty() || !hasValues) {
                ChartEmptyState(strings.noDataYet)
            } else {
                val gridColor = MaterialTheme.colorScheme.outline

                Canvas(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(150.dp)
                ) {
                    val h = size.height
                    val w = size.width
                    val strokePx = 1.dp.toPx()
                    val gridAlpha = gridColor.copy(alpha = 0.5f)
                    for (i in 0..3) {
                        val y = h * i / 3f
                        drawLine(
                            color = gridAlpha,
                            start = Offset(0f, y),
                            end = Offset(w, y),
                            strokeWidth = strokePx
                        )
                    }

                    val groupW = w / displayPoints.size.coerceAtLeast(1)
                    val barW = (groupW * 0.28f).coerceAtMost(20.dp.toPx())
                    val corner = CornerRadius(6f, 6f)
                    displayPoints.forEachIndexed { idx, pt ->
                        val centerX = groupW * idx + groupW / 2f
                        val sHeight = (((pt.sales / maxVal).toFloat() * (h - 8f)) * progress).coerceAtLeast(2f)
                        val eHeight = (((pt.expenses / maxVal).toFloat() * (h - 8f)) * progress).coerceAtLeast(2f)

                        if (pt.sales > 0) {
                            drawRoundRect(
                                color = PrimaryBlue,
                                topLeft = Offset(centerX - barW - 2f, h - sHeight),
                                size = Size(barW, sHeight),
                                cornerRadius = corner
                            )
                        }
                        if (pt.expenses > 0) {
                            drawRoundRect(
                                color = ExpenseCoral,
                                topLeft = Offset(centerX + 2f, h - eHeight),
                                size = Size(barW, eHeight),
                                cornerRadius = corner
                            )
                        }
                    }
                }
                Spacer(modifier = Modifier.height(6.dp))
                Row(
                    horizontalArrangement = Arrangement.SpaceAround,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    displayPoints.forEach { pt ->
                        Text(
                            text = pt.label,
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1
                        )
                    }
                }
            }
        }
    }
}

@Composable
fun ProfitTrendChartCard(
    title: String,
    points: List<ChartPoint>,
    modifier: Modifier = Modifier
) {
    val strings = LocalAppStrings.current
    val chartState = remember(points) {
        val display = points.takeLast(10)
        val hasData = display.any { it.profit != 0.0 }
        val minP = if (hasData) display.minOf { it.profit }.coerceAtMost(0.0) else 0.0
        val maxP = if (hasData) display.maxOf { it.profit }.coerceAtLeast(1.0) else 1.0
        val span = (maxP - minP).coerceAtLeast(1.0)
        Triple(hasData, display, minP to span)
    }
    val (hasData, displayPoints, minAndSpan) = chartState
    val (minP, span) = minAndSpan
    val linePath = remember { Path() }

    Card(
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        elevation = CardDefaults.cardElevation(defaultElevation = 2.dp),
        modifier = modifier.fillMaxWidth()
    ) {
        Column(modifier = Modifier.padding(16.dp)) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
                modifier = Modifier.fillMaxWidth()
            ) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold
                )
                LegendDot(color = ProfitEmerald, label = strings.profitLabel)
            }
            Spacer(modifier = Modifier.height(14.dp))
            if (displayPoints.isEmpty() || !hasData) {
                ChartEmptyState(strings.noDataYet)
            } else {
                val gridColor = MaterialTheme.colorScheme.outline

                Canvas(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(130.dp)
                ) {
                    val w = size.width
                    val h = size.height
                    val gridStroke = 1.dp.toPx()
                    val gridAlpha = gridColor.copy(alpha = 0.5f)
                    for (i in 0..2) {
                        val y = h * i / 2f
                        drawLine(gridAlpha, Offset(0f, y), Offset(w, y), gridStroke)
                    }
                    linePath.reset()
                    val stepX = if (displayPoints.size > 1) w / (displayPoints.size - 1) else w / 2f
                    displayPoints.forEachIndexed { idx, pt ->
                        val x = if (displayPoints.size > 1) idx * stepX else w / 2f
                        val y = h - (((pt.profit - minP) / span).toFloat() * (h - 16f) + 8f)
                        if (idx == 0) linePath.moveTo(x, y) else linePath.lineTo(x, y)
                    }
                    drawPath(
                        path = linePath,
                        color = ProfitEmerald,
                        style = Stroke(width = 3.dp.toPx(), cap = StrokeCap.Round)
                    )
                    val outerR = 5.dp.toPx()
                    val innerR = 3.5.dp.toPx()
                    displayPoints.forEachIndexed { idx, pt ->
                        val x = if (displayPoints.size > 1) idx * stepX else w / 2f
                        val y = h - (((pt.profit - minP) / span).toFloat() * (h - 16f) + 8f)
                        drawCircle(color = Color.White, radius = outerR, center = Offset(x, y))
                        drawCircle(color = ProfitEmerald, radius = innerR, center = Offset(x, y))
                    }
                }
                Spacer(modifier = Modifier.height(6.dp))
                Row(
                    horizontalArrangement = Arrangement.SpaceBetween,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    displayPoints.firstOrNull()?.let {
                        Text(it.label, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    displayPoints.lastOrNull()?.let {
                        Text(it.label, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
        }
    }
}

@Composable
fun CategoryBreakdownCard(
    title: String,
    items: List<Pair<String, Double>>,
    modifier: Modifier = Modifier
) {
    val strings = LocalAppStrings.current
    val total = remember(items) { items.sumOf { it.second } }
    val topItems = remember(items) { items.take(6) }

    Card(
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        elevation = CardDefaults.cardElevation(defaultElevation = 2.dp),
        modifier = modifier.fillMaxWidth()
    ) {
        Column(modifier = Modifier.padding(16.dp)) {
            Text(title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            Spacer(modifier = Modifier.height(12.dp))
            if (items.isEmpty() || total <= 0.0) {
                ChartEmptyState(strings.noDataYet)
            } else {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Canvas(modifier = Modifier.size(110.dp)) {
                        var startAngle = -90f
                        val arcStroke = Stroke(width = 22.dp.toPx())
                        items.forEachIndexed { idx, (_, amount) ->
                            val sweep = ((amount / total) * 360f).toFloat()
                            drawArc(
                                color = CHART_PALETTE[idx % CHART_PALETTE.size],
                                startAngle = startAngle,
                                sweepAngle = sweep,
                                useCenter = false,
                                style = arcStroke
                            )
                            startAngle += sweep
                        }
                    }
                    Spacer(modifier = Modifier.width(16.dp))
                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        topItems.forEachIndexed { idx, (label, amount) ->
                            val pct = ((amount / total) * 100).toInt()
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                modifier = Modifier.fillMaxWidth()
                            ) {
                                Box(
                                    modifier = Modifier
                                        .size(10.dp)
                                        .clip(CircleShape)
                                        .background(CHART_PALETTE[idx % CHART_PALETTE.size])
                                )
                                Spacer(modifier = Modifier.width(6.dp))
                                Text(
                                    text = "$label ($pct%)",
                                    style = MaterialTheme.typography.bodySmall,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f)
                                )
                                Text(
                                    text = CurrencyFormatter.formatBdt(amount),
                                    style = MaterialTheme.typography.labelSmall,
                                    fontWeight = FontWeight.Bold
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun LegendDot(color: Color, label: String) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Box(
            modifier = Modifier
                .size(8.dp)
                .clip(CircleShape)
                .background(color)
        )
        Spacer(modifier = Modifier.width(4.dp))
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
    }
}

@Composable
private fun ChartEmptyState(message: String) {
    Box(
        contentAlignment = Alignment.Center,
        modifier = Modifier
            .fillMaxWidth()
            .height(100.dp)
            .clip(RoundedCornerShape(12.dp))
            .background(MaterialTheme.colorScheme.surfaceVariant)
            .padding(12.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(
                imageVector = Icons.Default.BarChart,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant
            )
            Spacer(modifier = Modifier.width(8.dp))
            Text(
                text = message,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
    }
}
