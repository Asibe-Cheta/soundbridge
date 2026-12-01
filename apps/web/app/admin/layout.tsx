import { redirect } from 'next/navigation';
import { AdminShellClient } from '@/src/components/admin/AdminShellClient';
import { checkAdminServerGate } from '@/src/lib/admin-server-gate';

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const gate = await checkAdminServerGate();

  if (!gate.ok) {
    redirect(gate.reason === 'unauthenticated' ? '/login' : '/');
  }

  return <AdminShellClient>{children}</AdminShellClient>;
}
