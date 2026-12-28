'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { fetchWithSupabaseAuth } from '@/src/lib/fetch-with-supabase-auth';
import type { IncomeStatement } from '@/src/lib/financial-statements';
import { IncomeStatementSection } from './IncomeStatementSection';
import { OperatingExpensesSection } from './OperatingExpensesSection';
import { BalanceSheetSection } from './BalanceSheetSection';
import { adminStyles } from './styles';

type Response = {
  period: { from: string; to: string; label: string };
  income_statement: IncomeStatement;
};

/**
 * Income Statement, Operating expenses and Balance Sheet for the platform
 * revenue page. queryString is the page's own period selection.
 */
export function FinancialStatements({ queryString, dark }: { queryString: string; dark: boolean }) {
  const styles = adminStyles(dark);
  const [data, setData] = useState<Response | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetchWithSupabaseAuth(`/api/admin/financial-statements?${queryString}`);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Failed to load the income statement');
      setData(body);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load the income statement');
    }
  }, [queryString]);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <>
      {error && <div className="mt-8 p-4 bg-red-900/30 border border-red-500 rounded-lg text-red-300 text-sm">{error}</div>}
      {data && (
        <>
          <IncomeStatementSection statement={data.income_statement} periodLabel={data.period.label} styles={styles} />
          <OperatingExpensesSection
            fromDay={data.period.from.slice(0, 10)}
            toDay={data.period.to.slice(0, 10)}
            styles={styles}
            onChanged={load}
          />
        </>
      )}
      <BalanceSheetSection styles={styles} />
    </>
  );
}
