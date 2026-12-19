import React from 'react';
import Link from 'next/link';

interface WithdrawActionProps {
  /** From /api/subscription/status. Anything other than an explicit false is shown as paused. */
  withdrawalsPaused?: boolean;
}

/** Withdrawals happen on /wallet. This only links there, or says they are paused. */
const WithdrawAction: React.FC<WithdrawActionProps> = ({ withdrawalsPaused }) => {
  if (withdrawalsPaused !== false) {
    return (
      <span
        role="status"
        className="px-4 py-2 rounded-lg font-medium bg-gray-300 text-gray-700"
      >
        Withdrawals are paused
      </span>
    );
  }

  return (
    <Link
      href="/wallet"
      className="px-4 py-2 rounded-lg font-medium transition-colors bg-green-600 text-white hover:bg-green-700"
    >
      Open wallet
    </Link>
  );
};

export default WithdrawAction;
