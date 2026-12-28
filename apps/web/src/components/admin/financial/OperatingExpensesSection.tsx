'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { fetchWithSupabaseAuth } from '@/src/lib/fetch-with-supabase-auth';
import {
  EXPENSE_CATEGORIES,
  EXPENSE_CATEGORY_LABELS,
  EXPENSE_CURRENCIES,
  formatMinor,
  type ExpenseCategory,
} from '@/src/lib/financial-statements';
import { PRIMARY_BUTTON, SECONDARY_BUTTON, SMALL_BUTTON, type AdminStyles } from './styles';

type Expense = {
  id: string;
  category: string;
  description: string;
  amount: number;
  currency: string;
  incurred_on: string;
};

type FormState = { category: string; description: string; amount: string; currency: string; incurred_on: string };

function todayDay(): string {
  return new Date().toISOString().slice(0, 10);
}

const EMPTY_FORM = (): FormState => ({
  category: 'hosting',
  description: '',
  amount: '',
  currency: 'GBP',
  incurred_on: todayDay(),
});

export function OperatingExpensesSection({
  fromDay,
  toDay,
  styles,
  onChanged,
}: {
  fromDay: string;
  toDay: string;
  styles: AdminStyles;
  onChanged: () => void;
}) {
  const { text, muted, card, border, rowBorder, headBg, input } = styles;
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      setLoading(true);
      const res = await fetchWithSupabaseAuth(`/api/admin/operating-expenses?from=${fromDay}&to=${toDay}`);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Failed to load operating expenses');
      setExpenses(body.expenses ?? []);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load operating expenses');
    } finally {
      setLoading(false);
    }
  }, [fromDay, toDay]);

  useEffect(() => {
    load();
  }, [load]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const res = await fetchWithSupabaseAuth(
        editingId ? `/api/admin/operating-expenses/${editingId}` : '/api/admin/operating-expenses',
        {
          method: editingId ? 'PATCH' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(form),
        },
      );
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Failed to save the expense');
      setForm(EMPTY_FORM());
      setEditingId(null);
      await load();
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save the expense');
    } finally {
      setSaving(false);
    }
  };

  const startEdit = (x: Expense) => {
    setEditingId(x.id);
    setForm({
      category: x.category,
      description: x.description,
      amount: (x.amount / 100).toFixed(2),
      currency: x.currency,
      incurred_on: x.incurred_on,
    });
  };

  const remove = async (x: Expense) => {
    if (!window.confirm(`Delete "${x.description}" (${formatMinor(x.amount, x.currency)})?`)) return;
    setError(null);
    const res = await fetchWithSupabaseAuth(`/api/admin/operating-expenses/${x.id}`, { method: 'DELETE' });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      setError(body.error || 'Failed to delete the expense');
      return;
    }
    if (editingId === x.id) {
      setEditingId(null);
      setForm(EMPTY_FORM());
    }
    await load();
    onChanged();
  };

  const set = (key: keyof FormState) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));

  return (
    <div className={`mt-8 rounded-lg border overflow-hidden ${card}`}>
      <div className={`px-4 py-3 border-b ${border}`}>
        <h2 className={`font-semibold ${text}`}>Operating expenses</h2>
        <p className={`text-xs ${muted}`}>
          Running costs entered by hand. These are not in Stripe, so the Income Statement only includes what is entered
          here. The list shows entries dated in the selected period.
        </p>
      </div>

      <form onSubmit={save} className={`p-4 flex flex-wrap gap-4 items-end border-b ${border}`}>
        <div>
          <label className={`block text-xs mb-1 ${muted}`}>Category</label>
          <select value={form.category} onChange={set('category')} className={input}>
            {EXPENSE_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {EXPENSE_CATEGORY_LABELS[c]}
              </option>
            ))}
          </select>
        </div>
        <div className="flex-1 min-w-[200px]">
          <label className={`block text-xs mb-1 ${muted}`}>Description</label>
          <input
            type="text"
            value={form.description}
            onChange={set('description')}
            maxLength={500}
            placeholder="For example: Vercel Pro, December"
            className={`${input} w-full`}
          />
        </div>
        <div>
          <label className={`block text-xs mb-1 ${muted}`}>Amount</label>
          <input
            type="text"
            inputMode="decimal"
            value={form.amount}
            onChange={set('amount')}
            placeholder="0.00"
            className={`${input} w-28`}
          />
        </div>
        <div>
          <label className={`block text-xs mb-1 ${muted}`}>Currency</label>
          <select value={form.currency} onChange={set('currency')} className={input}>
            {EXPENSE_CURRENCIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className={`block text-xs mb-1 ${muted}`}>Date</label>
          <input type="date" value={form.incurred_on} onChange={set('incurred_on')} className={input} />
        </div>
        <button type="submit" disabled={saving} className={PRIMARY_BUTTON}>
          {editingId ? 'Save changes' : 'Add expense'}
        </button>
        {editingId && (
          <button
            type="button"
            onClick={() => {
              setEditingId(null);
              setForm(EMPTY_FORM());
            }}
            className={SECONDARY_BUTTON}
          >
            Cancel
          </button>
        )}
      </form>

      {error && <div className="mx-4 mt-4 p-3 bg-red-900/30 border border-red-500 rounded-lg text-red-300 text-sm">{error}</div>}

      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className={headBg}>
            <tr>
              <th className={`text-left px-4 py-2 ${muted}`}>Date</th>
              <th className={`text-left px-4 py-2 ${muted}`}>Category</th>
              <th className={`text-left px-4 py-2 ${muted}`}>Description</th>
              <th className={`text-right px-4 py-2 ${muted}`}>Amount</th>
              <th className={`text-right px-4 py-2 ${muted}`} />
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={5} className={`px-4 py-6 text-center ${muted}`}>
                  Loading...
                </td>
              </tr>
            ) : expenses.length === 0 ? (
              <tr>
                <td colSpan={5} className={`px-4 py-6 text-center ${muted}`}>
                  No operating expenses in this period
                </td>
              </tr>
            ) : (
              expenses.map((x) => (
                <tr key={x.id} className={rowBorder}>
                  <td className={`px-4 py-3 whitespace-nowrap ${muted}`}>{x.incurred_on}</td>
                  <td className={`px-4 py-3 ${text}`}>
                    {EXPENSE_CATEGORY_LABELS[x.category as ExpenseCategory] ?? x.category}
                  </td>
                  <td className={`px-4 py-3 ${text}`}>{x.description}</td>
                  <td className={`px-4 py-3 text-right whitespace-nowrap ${text}`}>{formatMinor(x.amount, x.currency)}</td>
                  <td className="px-4 py-3 text-right whitespace-nowrap">
                    <span className="inline-flex gap-2">
                      <button type="button" onClick={() => startEdit(x)} className={SMALL_BUTTON}>
                        Edit
                      </button>
                      <button type="button" onClick={() => remove(x)} className={SMALL_BUTTON}>
                        Delete
                      </button>
                    </span>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
