import assert from 'node:assert/strict';
import test from 'node:test';
import { createShareText, explainSplit } from '../src/formatters.js';
import { ValidationError } from '../src/validation.js';

const sampleBill = {
  title: 'Jantar de Sexta',
  currency: 'BRL',
  members: ['Ana', 'Bruno', 'Carla', 'Maria'],
  items: [
    { name: 'Pizza', price: 90, assignedTo: ['Ana', 'Bruno', 'Carla'] },
    { name: 'Cerveja', price: 60, assignedTo: ['Ana', 'Bruno'] },
    { name: 'Água', price: 12, assignedTo: ['Carla'] },
  ],
  tipPercent: 10,
  paidBy: 'Ana',
};

test('explainSplit formats clearly in pt, en, and es without broken placeholders', () => {
  for (const language of ['pt', 'en', 'es']) {
    const out = explainSplit({ ...sampleBill, language });
    assert.equal(out.language, language);
    assert.equal(out.kind, 'bill');
    assert.ok(out.explanation.includes('Ana'));
    assert.ok(out.explanation.includes('Maria'));
    assert.ok(!out.explanation.includes('undefined'));
    assert.ok(!out.explanation.includes('NaN'));
    assert.ok(!out.explanation.includes('null'));
  }

  const pt = explainSplit({ ...sampleBill, language: 'pt' });
  assert.ok(pt.explanation.includes('não consumiu itens'));
  assert.ok(pt.explanation.includes('Transferências sugeridas'));

  const en = explainSplit({ ...sampleBill, language: 'en' });
  assert.ok(en.explanation.includes('no items consumed'));
  assert.ok(en.explanation.includes('Suggested transfers'));

  const es = explainSplit({ ...sampleBill, language: 'es' });
  assert.ok(es.explanation.includes('no consumió ítems'));
  assert.ok(es.explanation.includes('Transferencias sugeridas'));
});

test('createShareText generates clean WhatsApp message and deep link in pt, en, and es', () => {
  for (const [language, method] of [['pt', 'Pix'], ['en', 'Venmo'], ['es', 'Alias']]) {
    const out = createShareText({
      ...sampleBill,
      language,
      paymentMethod: method,
      paymentKey: 'contato@exemplo.com',
    });
    assert.equal(out.language, language);
    assert.ok(out.text.includes('rattear.app'));
    assert.ok(out.text.includes(`${method}: contato@exemplo.com`));
    assert.ok(out.whatsappUrl.startsWith('https://wa.me/?text='));
    assert.ok(!out.text.includes('Maria')); // zero consumption omitted from share summary
  }
});

test('explainSplit and createShareText work for group settlements', () => {
  const input = {
    language: 'es',
    title: 'Viaje a Mendoza',
    currency: 'ARS',
    members: ['Lucía', 'Mateo'],
    expenses: [{ description: 'Bodega', amount: 50000, paidBy: 'Lucía' }],
  };
  const exp = explainSplit(input);
  assert.equal(exp.kind, 'settlement');
  assert.ok(exp.explanation.includes('Mateo → Lucía'));

  const share = createShareText(input);
  assert.equal(share.kind, 'settlement');
  assert.ok(share.text.includes('Mateo → Lucía'));
  assert.ok(share.text.includes('ARS'));
});

test('rejects unsupported language', () => {
  assert.throws(
    () => explainSplit({ ...sampleBill, language: 'fr' }),
    ValidationError
  );
});
