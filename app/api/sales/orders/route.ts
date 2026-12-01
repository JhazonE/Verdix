import { toLocalDateTime } from '@/lib/fiscal-utils';
import { NextRequest, NextResponse } from 'next/server';
import { withTransaction, query, getNextReference } from '../../../../lib/mysql';
import { assertNoPackages } from '@/lib/package-components-db';
import { PACKAGE_SALES_REFUSAL, isPackageRefusal } from '@/lib/package-components';

const VAT_RATE = 0.12;

// Helper function to format ISO date strings to MySQL format
function formatDateForMySQL(dateValue: string | null | undefined): string | null {
    if (!dateValue) return null;
    try {
        const date = new Date(dateValue);
        if (isNaN(date.getTime())) return null;
        // Format as YYYY-MM-DD HH:MM:SS
        return toLocalDateTime(date);
    } catch {
        return null;
    }
}

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const warehouseId = searchParams.get('warehouseId');
    const countOnly = searchParams.get('countOnly') === 'true';

    const page = parseInt(searchParams.get('page') || '1');
    const limit = parseInt(searchParams.get('limit') || '10');
    const offset = (page - 1) * limit;

    const status = searchParams.get('status');
    const startDate = searchParams.get('startDate');
    const endDate = searchParams.get('endDate');
    const salesPersonId = searchParams.get('salesPersonId');
    const customerId = searchParams.get('customerId');
    const salesArea = searchParams.get('salesArea');
    const reference = searchParams.get('reference');
    const search = searchParams.get('search');

    // Query to fetch all sales orders with customer information
    let baseQuery = `
      SELECT
        so.id,
        so.customer_id,
        c.name as customer_name,
        c.contact_number as customer_contact,
        c.payment_terms as customer_payment_terms,
        c.sales_area as customer_sales_area,
        so.order_date,
        so.delivery_date,
        so.reference,
        so.delivery_address,
        so.total,
        so.vat_amount,
        so.payment_method,
        so.status,
        so.notes,
        so.shipping,
        so.warehouse_id,
        so.sales_person_id,
        sp.name as sales_person_name,
        so.note,
        so.payment_reference,
        so.created_at,
        so.updated_at,
        (SELECT COUNT(*) FROM sales_invoices si WHERE si.sales_order_id = so.id) as invoice_count
      FROM sales_orders so
      LEFT JOIN customers c ON so.customer_id = c.id
      LEFT JOIN sales_persons sp ON so.sales_person_id = sp.id
      WHERE 1=1
    `;
    const params: any[] = [];

    if (warehouseId) {
      baseQuery += ' AND so.warehouse_id = ?';
      params.push(warehouseId);
    }

    if (status) {
      baseQuery += ' AND so.status = ?';
      params.push(status);
    }

    if (startDate) {
      baseQuery += ' AND so.order_date >= ?';
      params.push(startDate);
    }

    if (endDate) {
      baseQuery += ' AND so.order_date <= ?';
      params.push(endDate);
    }

    if (salesPersonId) {
      baseQuery += ' AND so.sales_person_id = ?';
      params.push(salesPersonId);
    }

    if (customerId) {
        baseQuery += ' AND so.customer_id = ?';
        params.push(customerId);
    }

    if (salesArea) {
        baseQuery += ' AND c.sales_area = ?';
        params.push(salesArea);
    }

    if (reference) {
        baseQuery += ' AND so.reference LIKE ?';
        params.push(`%${reference}%`);
    }

    if (search) {
        baseQuery += ' AND (c.name LIKE ? OR so.reference LIKE ? OR sp.name LIKE ?)';
        params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }

    if (countOnly) {
      const countQuery = `SELECT COUNT(*) as total FROM (${baseQuery}) as subquery`;
      const countResult = await query(countQuery, params);
      return NextResponse.json({
        success: true,
        total: countResult[0]?.total || 0,
        timestamp: new Date().toISOString()
      });
    }

    // Get total count for pagination
    const countQuery = `SELECT COUNT(*) as total FROM (${baseQuery}) as subquery`;
    const countResult = await query(countQuery, params);
    const totalRecords = countResult[0]?.total || 0;
    const totalPages = Math.ceil(totalRecords / limit);

    // Get total amount for summary
    const sumQuery = `SELECT COALESCE(SUM(so.total), 0) as totalAmount FROM sales_orders so LEFT JOIN customers c ON so.customer_id = c.id LEFT JOIN sales_persons sp ON so.sales_person_id = sp.id WHERE 1=1${warehouseId ? ' AND so.warehouse_id = ?' : ''}${status ? ' AND so.status = ?' : ''}${startDate ? ' AND so.order_date >= ?' : ''}${endDate ? ' AND so.order_date <= ?' : ''}${salesPersonId ? ' AND so.sales_person_id = ?' : ''}${customerId ? ' AND so.customer_id = ?' : ''}${salesArea ? ' AND c.sales_area = ?' : ''}${reference ? ' AND so.reference LIKE ?' : ''}${search ? ' AND (c.name LIKE ? OR so.reference LIKE ? OR sp.name LIKE ?)' : ''}`;
    const sumParams: any[] = [];
    if (warehouseId) sumParams.push(warehouseId);
    if (status) sumParams.push(status);
    if (startDate) sumParams.push(startDate);
    if (endDate) sumParams.push(endDate);
    if (salesPersonId) sumParams.push(salesPersonId);
    if (customerId) sumParams.push(customerId);
    if (salesArea) sumParams.push(salesArea);
    if (reference) sumParams.push(`%${reference}%`);
    if (search) sumParams.push(`%${search}%`, `%${search}%`, `%${search}%`);
    const sumResult = await query(sumQuery, sumParams);
    const totalAmount = parseFloat(sumResult[0]?.totalAmount || 0);

    // Append standard ordering and pagination
    let ordersQuery = baseQuery + ' ORDER BY so.created_at DESC LIMIT ? OFFSET ?';
    params.push(limit, offset);

    const salesOrders = await query(ordersQuery, params);

    // Fetch items for each order
    const ordersWithItems = await Promise.all(
      salesOrders.map(async (row: any) => {
        const itemsQuery = `
          SELECT
            soi.id,
            soi.product_id,
            soi.product_name,
            p.barcode,
            soi.quantity,
            soi.price,
            soi.selling_unit_id,
            soi.selling_unit_name,
            soi.selling_unit_factor,
            soi.vatable,
            (soi.quantity * soi.price) as subtotal
          FROM sales_order_items soi
          LEFT JOIN products p ON soi.product_id = p.id
          WHERE soi.sales_order_id = ?
          ORDER BY soi.created_at ASC
        `;

        const items = await query(itemsQuery, [row.id]);

        // Transform items to match the expected format
        const formattedItems = items.map((item: any) => ({
          product: {
            id: item.product_id,
            name: item.product_name,
            barcode: item.barcode || '',
            price: parseFloat(item.price),
          },
          quantity: Number(item.quantity),
          price: parseFloat(item.price),
          sellingUnitId: item.selling_unit_id || undefined,
          sellingUnitName: item.selling_unit_name || undefined,
          sellingUnitFactor: item.selling_unit_factor !== null ? Number(item.selling_unit_factor) : undefined,
          vatable: Boolean(item.vatable),
        }));

        return {
          id: row.id,
          customer: {
            id: row.customer_id || '',
            name: row.customer_name || 'Walk-in Customer',
            contactNumber: row.customer_contact || '',
            paymentTerms: row.customer_payment_terms || '',
            salesArea: row.customer_sales_area || '',
          },
          salesPerson: row.sales_person_name || row.sales_person_id || '',
          salesPersonId: row.sales_person_id || '',
          orderDate: row.order_date,
          deliveryDate: row.delivery_date,
          reference: row.reference,
          deliveryAddress: row.delivery_address,
          total: parseFloat(row.total),
          vatAmount: parseFloat(row.vat_amount || 0),
          formattedTotal: `₱${parseFloat(row.total).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
          paymentMethod: row.payment_method || '',
          paymentReference: row.payment_reference || '',
          status: row.status as 'Pending' | 'Paid' | 'Shipped' | 'Delivered' | 'Failed' | 'Returned',
          notes: row.notes,
          items: formattedItems,
          date: row.order_date, // For compatibility with Sale type
          invoiceDate: row.order_date,
          hasInvoice: Number(row.invoice_count) > 0,
        };
      })
    );

    return NextResponse.json({
      success: true,
      data: ordersWithItems,
      pagination: {
        page,
        limit,
        totalRecords,
        totalPages
      },
      summary: {
        totalCount: totalRecords,
        totalAmount: totalAmount
      },
      count: ordersWithItems.length
    });
  } catch (error) {
    console.error('Error fetching sales orders:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to fetch sales orders' },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const {
      customer,
      orderDate,
      deliveryDate,
      reference,
      deliveryAddress,
      paymentMethod,
      paymentReference,
      status,
      shipping,
      warehouse,
      salesPerson,
      note,
      items
    } = body;
    
    // Basic validation
    if (!customer || !customer.id) {
        return NextResponse.json(
            { success: false, error: 'Customer is required' },
            { status: 400 }
        );
    }

    if (!items || !Array.isArray(items) || items.length === 0) {
        return NextResponse.json(
            { success: false, error: 'At least one item is required' },
            { status: 400 }
        );
    }

    // Validate items have products
    for (const item of items) {
        if (!item.product || !item.product.id) {
            return NextResponse.json(
                { success: false, error: `Product information missing for one or more items` },
                { status: 400 }
            );
        }
    }

    // Packages are sold from the POS only. Refused before the SO number is allocated.
    await assertNoPackages(items.map((item: any) => item.product.id), PACKAGE_SALES_REFUSAL);

    // Generate order ID
    const orderId = `SO-${Date.now()}`;

    // Prices are VAT-exclusive here — a VATable line adds 12% on top rather
    // than having VAT backed out of an inclusive price the way POS does.
    // `item.vatable` is the per-line checkbox from the form: it defaults
    // from the product's own vatStatus but staff can override it per line,
    // so the charge follows the submitted flag, not a re-derived status.
    // NOTE: matches the pre-existing behavior of NOT folding `shipping` into
    // `total` here (unlike the Sales Invoice path) — shipping is saved to
    // its own column only. Not something this change should silently alter.
    let itemsTotal = 0;
    let vatAmount = 0;
    for (const item of items) {
      const lineTotal = item.price * item.quantity;
      itemsTotal += lineTotal;
      if (item.vatable) vatAmount += lineTotal * VAT_RATE;
    }
    const total = itemsTotal + vatAmount;

    return await withTransaction(async (connection) => {
      // Allocate the SO number from the shared counter, on THIS transaction's
      // connection: a rolled-back order releases its number instead of
      // leaving a gap.
      //
      // The client used to generate this with Math.random(), which could
      // collide (50% odds by ~1,200 orders) and carried no ordering. Any
      // reference sent by the client is ignored.
      const nextOrderVal = await getNextReference('sales_order', connection);
      const orderReference = `SO-${nextOrderVal.toString().padStart(6, '0')}`;

      // Insert sales order
      const insertOrderQuery = `
        INSERT INTO sales_orders (
          id, customer_id, order_date, delivery_date, reference,
          delivery_address, total, vat_amount, payment_method, payment_reference, status, shipping,
          warehouse_id, sales_person_id, note
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `;

      await connection.query(insertOrderQuery, [
        orderId,
        customer.id,
        formatDateForMySQL(orderDate),
        formatDateForMySQL(deliveryDate),
        orderReference,
        deliveryAddress || null,
        total,
        vatAmount,
        paymentMethod,
        paymentReference || null,
        status || 'Pending',
        shipping || 0,
        warehouse || null,
        salesPerson || null,
        note || null
      ]);

      // Insert order items and handle inventory
      const insertItemQuery = `
        INSERT INTO sales_order_items (
          id, sales_order_id, product_id, product_name, quantity, price,
          selling_unit_id, selling_unit_name, selling_unit_factor, vatable
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `;

      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const itemId = `SOI-${Date.now()}-${i + 1}-${Math.random().toString(36).substr(2, 5)}`;

        await connection.query(insertItemQuery, [
          itemId,
          orderId,
          item.product.id,
          item.product.name,
          item.quantity,
          item.price,
          item.sellingUnitId ?? null,
          item.sellingUnitName ?? null,
          item.sellingUnitFactor ?? null,
          item.vatable ? 1 : 0,
        ]);
        // NOTE: stock is NOT deducted at order creation. A sales order is a
        // commitment; inventory is deducted when the order is delivered
        // (see /sales/orders/[id]/deliver).
      }

      return NextResponse.json({
        success: true,
        data: { id: orderId },
        message: 'Sales order created successfully'
      });
    });
  } catch (error: any) {
    console.error('Error creating sales order:', error);
    if (isPackageRefusal(error) || (error.message && error.message.includes('Insufficient stock'))) {
        return NextResponse.json(
            { success: false, error: error.message },
            { status: 400 }
        );
    }
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to create sales order' },
      { status: 500 }
    );
  }
}
