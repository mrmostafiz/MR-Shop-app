package com.example

import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.example.data.database.MrShopDatabase
import com.example.data.entities.CustomerEntity
import com.example.data.entities.ProductEntity
import com.example.data.repository.AuthResult
import com.example.data.repository.ShopRepository
import com.example.domain.models.PaymentMethodType
import com.example.domain.models.PosCartItem
import com.example.domain.models.StockMovementType
import com.example.sync.SyncManager
import com.example.utils.PasswordHasher
import com.example.utils.SecurePreferences
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class MrShopRepositoryTest {

    private lateinit var context: Context
    private lateinit var db: MrShopDatabase
    private lateinit var prefs: SecurePreferences
    private lateinit var syncManager: SyncManager
    private lateinit var repository: ShopRepository

    @Before
    fun setup() {
        context = ApplicationProvider.getApplicationContext()
        db = Room.inMemoryDatabaseBuilder(context, MrShopDatabase::class.java)
            .allowMainThreadQueries()
            .build()
        prefs = SecurePreferences(context)
        syncManager = SyncManager(context)
        repository = ShopRepository(context, db, prefs, syncManager)
    }

    @After
    fun teardown() {
        db.close()
    }

    @Test
    fun `password hashing verifies salted hashes accurately`() {
        val hash = PasswordHasher.hashPassword("ChangeMe123!")
        assertTrue(PasswordHasher.verifyPassword("ChangeMe123!", hash))
        assertFalse(PasswordHasher.verifyPassword("WrongPass", hash))
    }

    @Test
    fun `default admin is seeded and forced to change password`() = runTest {
        repository.ensureSeeded()
        val loginRes = repository.login("admin", "ChangeMe123!")
        assertTrue(loginRes is AuthResult.Success)
        val admin = (loginRes as AuthResult.Success).user
        assertTrue(admin.mustChangePassword)

        val updated = repository.changePassword(admin.uuid, "NewStrongPass#2026")
        assertNotNull(updated)
        assertFalse(updated!!.mustChangePassword)
        assertTrue(repository.login("admin", "NewStrongPass#2026") is AuthResult.Success)
    }

    @Test
    fun `atomic sale updates stock, cash book, customer due, and queues sync`() = runTest {
        repository.ensureSeeded()
        val admin = (repository.login("admin", "ChangeMe123!") as AuthResult.Success).user

        val product = repository.saveProduct(
            actor = admin,
            product = ProductEntity(
                name = "Samsung Charger 25W",
                sku = "SAM-25W",
                barcode = "8801234567890",
                purchasePrice = 900.0,
                sellingPrice = 1400.0,
                wholesalePrice = 1250.0,
                currentStock = 10,
                minStockAlert = 2
            )
        ).getOrThrow()

        val customer = repository.saveCustomer(
            actor = admin,
            customer = CustomerEntity(name = "Rahim Telecom", phone = "01711000000")
        ).getOrThrow()

        // Partial credit sale: 2 units @ 1400 = 2800, discount 100 -> grandTotal 2700, paid 1500 cash, due 1200
        val sale = repository.createSaleAtomic(
            actor = admin,
            cartItems = listOf(PosCartItem(product = product, quantity = 2)),
            invoiceDiscount = 100.0,
            paidAmount = 1500.0,
            paymentMethod = PaymentMethodType.CASH,
            customPaymentMethod = "",
            selectedCustomer = customer,
            manualCustomerName = "",
            manualCustomerPhone = "",
            notes = ""
        ).getOrThrow()

        assertEquals(2700.0, sale.grandTotal, 0.01)
        assertEquals(1500.0, sale.paidAmount, 0.01)
        assertEquals(1200.0, sale.dueAmount, 0.01)
        // Gross profit = 2700 - (2 * 900) = 900
        assertEquals(900.0, sale.grossProfit, 0.01)

        val freshProduct = db.productDao().findById(product.id)!!
        assertEquals(8, freshProduct.currentStock)

        val freshCustomer = db.customerDao().findById(customer.id)!!
        assertEquals(1200.0, freshCustomer.totalDue, 0.01)

        // CashBook should record ONLY 1500 cash received (NOT 2700!)
        val cashEntries = db.cashBookDao().getAll()
        assertEquals(1500.0, cashEntries.sumOf { it.amount }, 0.01)

        // Sync queue must retain all pending offline events
        val pendingCount = db.syncQueueDao().observePendingCount().first()
        assertTrue(pendingCount >= 4)
    }

    @Test
    fun `negative stock is blocked by default`() = runTest {
        repository.ensureSeeded()
        val admin = (repository.login("admin", "ChangeMe123!") as AuthResult.Success).user
        val product = repository.saveProduct(
            actor = admin,
            product = ProductEntity(
                name = "HDMI Cable",
                purchasePrice = 150.0,
                sellingPrice = 300.0,
                currentStock = 2
            )
        ).getOrThrow()

        val result = repository.recordStockMovementAtomic(
            actor = admin,
            productId = product.id,
            movementType = StockMovementType.STOCK_OUT,
            quantity = 5,
            unitCost = 150.0
        )
        assertTrue(result.isFailure)
        assertEquals(2, db.productDao().findById(product.id)!!.currentStock)
    }

    @Test
    fun `product with sales history is deactivated instead of hard deleted`() = runTest {
        repository.ensureSeeded()
        val admin = (repository.login("admin", "ChangeMe123!") as AuthResult.Success).user
        val product = repository.saveProduct(
            actor = admin,
            product = ProductEntity(
                name = "USB-C Hub",
                purchasePrice = 500.0,
                sellingPrice = 850.0,
                currentStock = 5
            )
        ).getOrThrow()

        repository.createSaleAtomic(
            actor = admin,
            cartItems = listOf(PosCartItem(product = product, quantity = 1)),
            invoiceDiscount = 0.0,
            paidAmount = 850.0,
            paymentMethod = PaymentMethodType.BKASH,
            customPaymentMethod = "",
            selectedCustomer = null,
            manualCustomerName = "",
            manualCustomerPhone = "",
            notes = ""
        ).getOrThrow()

        val hardDeleted = repository.deleteProductSafely(admin, product).getOrThrow()
        assertFalse(hardDeleted)
        val after = db.productDao().findById(product.id)!!
        assertEquals("INACTIVE", after.status)
    }

    @Test
    fun `v1_9_9 PosUiState handles NaN, Infinity, and bad numeric input without throwing`() {
        val state = com.example.ui.sales.PosUiState(
            cart = listOf(
                PosCartItem(
                    product = ProductEntity(name = "Fan", sellingPrice = 1000.0, purchasePrice = 700.0, currentStock = 5),
                    quantity = 1
                )
            ),
            discountText = "Infinity",
            paidAmountText = "NaN",
            paymentMode = "PARTIAL"
        )
        assertEquals(0.0, state.discountAmount, 0.01)
        assertEquals(1000.0, state.grandTotal, 0.01)
        assertEquals(0.0, state.effectivePaid, 0.01)
        assertEquals(1000.0, state.dueAmount, 0.01)
    }

    @Test
    fun `v1_9_9 collectCustomerDueAtomic caps overpayment at totalDue and emits unique alerts`() = runTest {
        repository.ensureSeeded()
        val admin = (repository.login("admin", "ChangeMe123!") as AuthResult.Success).user
        val customer = repository.saveCustomer(
            actor = admin,
            customer = CustomerEntity(name = "Karim Store", totalPurchase = 1000.0, totalPaid = 500.0, totalDue = 500.0)
        ).getOrThrow()

        // First collect 200 (partial)
        repository.collectCustomerDueAtomic(admin, customer.id, 200.0, PaymentMethodType.CASH, "", "p1").getOrThrow()
        // Second immediate collect 1000 -> should cap to remaining 300 due
        repository.collectCustomerDueAtomic(admin, customer.id, 1000.0, PaymentMethodType.CASH, "", "p2").getOrThrow()

        val updatedCust = db.customerDao().findById(customer.id)!!
        assertEquals(0.0, updatedCust.totalDue, 0.01)
        assertEquals(1000.0, updatedCust.totalPaid, 0.01)

        val alerts = db.appAlertDao().observeAll().first().filter { it.alertKey.startsWith("due_pay_") }
        assertEquals(2, alerts.size)
        assertEquals(200.0 + 300.0, db.cashBookDao().getAll().sumOf { it.amount }, 0.01)
    }

    @Test
    fun `v1_9_9 processSaleReturnAtomic caps discounted refund, blocks double return, and syncs customerUuid ledger`() = runTest {
        repository.ensureSeeded()
        val admin = (repository.login("admin", "ChangeMe123!") as AuthResult.Success).user
        val product = repository.saveProduct(
            actor = admin,
            product = ProductEntity(name = "Blender", purchasePrice = 1200.0, sellingPrice = 2000.0, currentStock = 4)
        ).getOrThrow()
        val customer = repository.saveCustomer(
            actor = admin,
            customer = CustomerEntity(name = "Nasir", phone = "01800000000")
        ).getOrThrow()

        // Sale with 500 discount -> grandTotal 1500
        val sale = repository.createSaleAtomic(
            actor = admin,
            cartItems = listOf(PosCartItem(product = product, quantity = 1)),
            invoiceDiscount = 500.0,
            paidAmount = 1000.0,
            paymentMethod = PaymentMethodType.CASH,
            customPaymentMethod = "",
            selectedCustomer = customer,
            manualCustomerName = "",
            manualCustomerPhone = "",
            notes = ""
        ).getOrThrow()

        // Simulate synced sale where customerId is null and only customerUuid is populated
        val detachedSale = sale.copy(customerId = null)
        db.saleDao().upsertSale(detachedSale)
        val item = db.saleDao().getItemsForSale(sale.id).first()

        repository.processSaleReturnAtomic(admin, detachedSale, item, 1).getOrThrow()
        val afterSale = db.saleDao().findSaleByUuid(sale.uuid)!!
        assertEquals(0.0, afterSale.grandTotal, 0.01)
        assertEquals(0.0, afterSale.dueAmount, 0.01)
        assertEquals(0.0, afterSale.paidAmount, 0.01)

        val afterCust = db.customerDao().findByUuid(customer.uuid)!!
        assertEquals(0.0, afterCust.totalDue, 0.01)
        assertEquals(0.0, afterCust.totalPurchase, 0.01)

        // Second return on stale snapshot must be rejected
        val secondAttempt = repository.processSaleReturnAtomic(admin, detachedSale, item, 1)
        assertTrue(secondAttempt.isFailure)
    }

    @Test
    fun `v1_9_9 BackupHelper inspect and restore handle Web data wrapper, nested sale items, and tally recalculation`() = runTest {
        val webBackupJson = """
            {
              "schemaVersion": 2,
              "exportedAt": 1700000000000,
              "source": "MR_SHOP_WEB",
              "data": {
                "products": [
                  { "uuid": "p-web-1", "name": "Iron", "purchasePrice": 600, "sellingPrice": 900, "currentStock": 3 }
                ],
                "sales": [
                  {
                    "uuid": "s-web-1",
                    "invoiceNumber": "INV-WEB-01",
                    "customerName": "Walk-in",
                    "subtotal": 900,
                    "grandTotal": 900,
                    "paidAmount": 900,
                    "items": [
                      { "uuid": "si-web-1", "saleUuid": "s-web-1", "productUuid": "p-web-1", "productName": "Iron", "quantity": 1, "unitPrice": 900, "purchasePrice": 600, "lineTotal": 900, "lineProfit": 300 }
                    ]
                  }
                ],
                "cashBook": [
                  { "uuid": "cb-web-1", "entryType": "CASH_IN", "sourceType": "SALE", "referenceUuid": "s-web-1", "description": "Sale", "amount": 900, "balanceAfter": 900 }
                ],
                "tallyPersons": [
                  { "uuid": "tp-web-1", "name": "Mamun", "totalGiven": 0, "totalReceived": 0, "netBalance": 0 }
                ],
                "tallyEntries": [
                  { "uuid": "te-web-1", "personUuid": "tp-web-1", "personName": "Mamun", "entryType": "GIVEN", "amount": 1500, "purpose": "Baki", "entryDate": 1700000001000 }
                ]
              }
            }
        """.trimIndent()

        val inspection = com.example.utils.BackupHelper.inspectBackupForRestore(db, webBackupJson).getOrThrow()
        assertEquals(1, inspection.productsCount)
        assertEquals(1, inspection.salesCount)
        assertEquals(1, inspection.tallyPersonsCount)

        com.example.utils.BackupHelper.restoreFromJson(db, webBackupJson).getOrThrow()
        val restoredSale = db.saleDao().findSaleByUuid("s-web-1")!!
        val restoredItems = db.saleDao().getItemsForSale(restoredSale.id)
        assertEquals(1, restoredItems.size)
        assertEquals(1, db.cashBookDao().getAll().size)

        val tp = db.tallyPersonDao().findByUuid("tp-web-1")!!
        assertEquals(1500.0, tp.totalGiven, 0.01)
        assertEquals(1500.0, tp.netBalance, 0.01)
    }
}
