import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateSettlement, splitBill } from '../src/math.js';
import { ValidationError } from '../src/validation.js';

test('splitBill reconciles odd cent division (100 / 3) with exact grand total', () => {
  const res = splitBill({
    currency: 'BRL',
    members: ['Ana', 'Bruno', 'Carla'],
    items: [{ name: 'Pizza', price: 100 }],
    tipPercent: 10,
    discountPercent: 0,
  });

  assert.equal(res.summary.subtotalMinor, 10000);
  assert.equal(res.summary.tipTotalMinor, 1000);
  assert.equal(res.summary.grandTotalMinor, 11000);
  assert.equal(res.summary.reconciledSumMinor, 11000);
  assert.equal(res.perMember.reduce((a, m) => a + m.totalMinor, 0), 11000);
});

test('splitBill enforces zero-consumption member pays strictly 0 even with tip and discount', () => {
  const res = splitBill({
    currency: 'BRL',
    members: ['Ana', 'Bruno', 'Carla', 'Maria'],
    items: [
      { name: 'Chopp', price: 120, assignedTo: ['Ana', 'Bruno'] },
      { name: 'Suco', price: 20, assignedTo: ['Carla'] },
    ],
    tipPercent: 10,
    discountPercent: 10,
  });

  const maria = res.perMember.find((m) => m.member === 'Maria');
  assert.equal(maria.subtotalMinor, 0);
  assert.equal(maria.discountMinor, 0);
  assert.equal(maria.tipMinor, 0);
  assert.equal(maria.totalMinor, 0);
  assert.equal(res.summary.reconciledSumMinor, res.summary.grandTotalMinor);
});

test('splitBill supports zero-decimal currencies (JPY and CLP) without fractional drift', () => {
  const jpy = splitBill({
    currency: 'JPY',
    members: ['Ken', 'Mina', 'Sora'],
    items: [{ name: 'Ramen set', price: 3500 }],
    tipPercent: 0,
  });
  assert.equal(jpy.decimals, 0);
  assert.equal(jpy.summary.grandTotal, 3500);
  assert.equal(jpy.summary.reconciledSumMinor, 3500);
  assert.deepEqual(
    jpy.perMember.map((m) => m.total),
    [1167, 1167, 1166]
  );

  const clp = splitBill({
    currency: 'CLP',
    members: ['A', 'B'],
    items: [{ name: 'Empanadas', price: 10500 }],
    tipPercent: 10,
  });
  assert.equal(clp.decimals, 0);
  assert.equal(clp.summary.grandTotal, 11550);
  assert.equal(clp.summary.reconciledSumMinor, 11550);
});

test('splitBill handles 0% and 100% discount and tip boundaries accurately', () => {
  const fullDiscount = splitBill({
    currency: 'USD',
    members: ['Alex', 'Sam'],
    items: [{ name: 'Burgers', price: 50 }],
    discountPercent: 100,
    tipPercent: 100,
  });
  assert.equal(fullDiscount.summary.discountTotalMinor, 5000);
  assert.equal(fullDiscount.summary.netSubtotalMinor, 0);
  assert.equal(fullDiscount.summary.tipTotalMinor, 0);
  assert.equal(fullDiscount.summary.grandTotalMinor, 0);

  const maxTip = splitBill({
    currency: 'USD',
    members: ['Alex', 'Sam'],
    items: [{ name: 'Burgers', price: 50 }],
    discountPercent: 0,
    tipPercent: 100,
  });
  assert.equal(maxTip.summary.tipTotalMinor, 5000);
  assert.equal(maxTip.summary.grandTotalMinor, 10000);
});

test('splitBill with multiple payers computes zero-sum settlement transfers', () => {
  const res = splitBill({
    currency: 'BRL',
    members: ['Ana', 'Bruno', 'Carla'],
    items: [
      { name: 'Pizza', price: 90, assignedTo: ['Ana', 'Bruno', 'Carla'] },
      { name: 'Cerveja', price: 60, assignedTo: ['Ana', 'Bruno'] },
      { name: 'Água', price: 12, assignedTo: ['Carla'] },
    ],
    tipPercent: 10,
    // Assigned subtotal = 162, tip 10% = 16.20, grand total = 178.20
    paidBy: [
      { member: 'Ana', amount: 100 },
      { member: 'Bruno', amount: 78.2 },
    ],
  });

  assert.equal(res.summary.grandTotal, 178.2);
  assert.ok(res.settlement);
  assert.equal(res.settlement.netSumMinor, 0);

  // Applying transfers must zero every balance
  const after = Object.fromEntries(res.settlement.balances.map((b) => [b.member, b.netMinor]));
  for (const tr of res.settlement.transfers) {
    after[tr.from] += tr.amountMinor;
    after[tr.to] -= tr.amountMinor;
  }
  for (const net of Object.values(after)) {
    assert.equal(net, 0);
  }
});

test('splitBill supports unitPrice * quantity and explicit empty assignedTo (unassigned)', () => {
  const res = splitBill({
    currency: 'EUR',
    members: ['Eva', 'Leo'],
    items: [
      { name: 'Coffee', unitPrice: 3.5, quantity: 3, assignedTo: ['Eva', 'Leo'] },
      { name: 'Mystery item', price: 10, assignedTo: [] },
    ],
    tipPercent: 0,
  });

  assert.equal(res.summary.subtotal, 20.5);
  assert.equal(res.summary.assignedSubtotal, 10.5);
  assert.equal(res.summary.unassignedSubtotal, 10);
  assert.equal(res.summary.grandTotal, 10.5);
});

test('calculateSettlement handles multi-currency, multiple payers, percentage and custom splits with zero-sum', () => {
  const res = calculateSettlement({
    title: 'Bariloche Trip',
    currency: 'BRL',
    members: ['Ana', 'Bruno', 'Carla', 'Diego'],
    rates: { USD: 5.5, ARS: 0.005 },
    expenses: [
      {
        description: 'Hotel',
        amount: 400,
        currency: 'USD',
        paidBy: [
          { member: 'Ana', amount: 300 },
          { member: 'Bruno', amount: 100 },
        ],
        splitAmong: ['Ana', 'Bruno', 'Carla', 'Diego'],
      },
      {
        description: 'Cena',
        amount: 40000,
        currency: 'ARS',
        paidBy: 'Carla',
        shares: [
          { member: 'Ana', percentage: 40 },
          { member: 'Bruno', percentage: 30 },
          { member: 'Carla', percentage: 20 },
          { member: 'Diego', percentage: 10 },
        ],
      },
      {
        description: 'Uber',
        amount: 100,
        currency: 'BRL',
        paidBy: 'Diego',
        shares: [
          { member: 'Ana', amount: 25 },
          { member: 'Bruno', amount: 25 },
          { member: 'Carla', amount: 25 },
          { member: 'Diego', amount: 25 },
        ],
      },
    ],
  });

  assert.equal(res.summary.netSumMinor, 0);
  assert.ok(res.transfers.length <= 3);

  const after = Object.fromEntries(res.balances.map((b) => [b.member, b.netMinor]));
  for (const tr of res.transfers) {
    after[tr.from] += tr.amountMinor;
    after[tr.to] -= tr.amountMinor;
  }
  for (const net of Object.values(after)) {
    assert.equal(net, 0);
  }
});

test('calculateSettlement exact-match pass minimizes transfers for paired balances', () => {
  const res = calculateSettlement({
    currency: 'USD',
    balances: [
      { member: 'A', netAmount: 50 },
      { member: 'B', netAmount: 30 },
      { member: 'C', netAmount: -50 },
      { member: 'D', netAmount: -30 },
    ],
  });
  assert.equal(res.summary.transferCount, 2);
  assert.equal(res.summary.netSumMinor, 0);
});

test('calculateSettlement returns 0 transfers when everyone is already settled', () => {
  const res = calculateSettlement({
    currency: 'BRL',
    members: ['Ana', 'Bruno'],
    expenses: [
      { description: 'Lunch', amount: 80, paidBy: 'Ana' },
      { description: 'Dinner', amount: 80, paidBy: 'Bruno' },
    ],
  });
  assert.equal(res.transfers.length, 0);
  assert.equal(res.summary.isSettled, true);
});

test('rejects invalid inputs: negative amounts, tip > 100, bad currency, unknown member, non-zero balances', () => {
  assert.throws(
    () => splitBill({ currency: 'BRL', members: ['Ana'], items: [{ name: 'Bad', price: -10 }] }),
    ValidationError
  );

  assert.throws(
    () => splitBill({ currency: 'BRL', members: ['Ana'], items: [{ name: 'Ok', price: 10 }], tipPercent: 101 }),
    ValidationError
  );

  assert.throws(
    () => splitBill({ currency: 'INVALID', members: ['Ana'], items: [{ name: 'Ok', price: 10 }] }),
    ValidationError
  );

  assert.throws(
    () => splitBill({ currency: 'BRL', members: ['Ana'], items: [{ name: 'Ok', price: 10, assignedTo: ['Ghost'] }] }),
    ValidationError
  );

  assert.throws(
    () => splitBill({ currency: 'BRL', members: ['Ana', 'Ana'], items: [{ name: 'Ok', price: 10 }] }),
    ValidationError
  );

  assert.throws(
    () => calculateSettlement({
      currency: 'BRL',
      balances: [
        { member: 'Ana', netAmount: 50 },
        { member: 'Bruno', netAmount: -49 },
      ],
    }),
    (err) => err instanceof ValidationError && err.code === 'NON_ZERO_SUM'
  );

  assert.throws(
    () => calculateSettlement({
      currency: 'BRL',
      members: ['Ana', 'Bruno'],
      expenses: [{ description: 'Hotel', amount: 100, currency: 'USD', paidBy: 'Ana' }],
    }),
    ValidationError
  );

  // tipAmount > 0 when net assigned subtotal is 0 must be rejected (prevents broken reconciliation)
  assert.throws(
    () => splitBill({
      currency: 'BRL',
      members: ['Ana', 'Bruno'],
      items: [{ name: 'Freebie', price: 0 }],
      tipAmount: 10,
    }),
    ValidationError
  );

  // Ambiguous item with both price and unitPrice must be rejected
  assert.throws(
    () => splitBill({
      currency: 'BRL',
      members: ['Ana'],
      items: [{ name: 'Beer', price: 30, unitPrice: 10, quantity: 3 }],
    }),
    ValidationError
  );

  // Ambiguous expense with both shares and splitAmong must be rejected
  assert.throws(
    () => calculateSettlement({
      currency: 'BRL',
      members: ['Ana', 'Bruno'],
      expenses: [
        {
          description: 'Dinner',
          amount: 100,
          paidBy: 'Ana',
          splitAmong: ['Ana', 'Bruno'],
          shares: [
            { member: 'Ana', percentage: 50 },
            { member: 'Bruno', percentage: 50 },
          ],
        },
      ],
    }),
    ValidationError
  );

  // Ambiguous balance mixing netAmount with paid/owed must be rejected
  assert.throws(
    () => calculateSettlement({
      currency: 'BRL',
      balances: [
        { member: 'Ana', netAmount: 50, paid: 100, owed: 50 },
        { member: 'Bruno', netAmount: -50 },
      ],
    }),
    ValidationError
  );

  // Multi-currency overflow protection
  assert.throws(
    () => calculateSettlement({
      currency: 'BRL',
      members: ['Ana', 'Bruno'],
      rates: { USD: 100_000 },
      expenses: [{ description: 'Huge', amount: 50_000_000, currency: 'USD', paidBy: 'Ana' }],
    }),
    ValidationError
  );
});

test('math engine ignores explicit null on unused mutually-exclusive optional fields', () => {
  const split = splitBill({
    currency: 'BRL',
    members: ['Ana', 'Bruno'],
    items: [{ name: 'Beer', price: null, unitPrice: 15, quantity: 4, assignedTo: null }],
    tipPercent: 10,
    tipAmount: null,
    discountPercent: null,
    discountAmount: null,
    paidBy: null,
  });
  assert.equal(split.summary.grandTotal, 66);

  const settledBalances = calculateSettlement({
    currency: 'USD',
    balances: [
      { member: 'Ana', netAmount: 25, paid: null, owed: null },
      { member: 'Bruno', netAmount: -25, paid: null, owed: null },
    ],
  });
  assert.equal(settledBalances.transfers.length, 1);
  assert.equal(settledBalances.transfers[0].amount, 25);

  const settledShares = calculateSettlement({
    currency: 'BRL',
    members: ['Ana', 'Bruno'],
    expenses: [
      {
        description: 'Dinner',
        amount: 100,
        paidBy: 'Ana',
        splitAmong: null,
        shares: [
          { member: 'Ana', percentage: 60, amount: null },
          { member: 'Bruno', percentage: 40, amount: null },
        ],
      },
    ],
  });
  assert.equal(settledShares.transfers[0].amount, 40);
});
