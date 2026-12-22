/** Why the dashboard looks empty, and the way to finish signing in (US-738). */
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';

export default function SecondFactorNotice() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  return (
    <div
      role="alert"
      className="mb-4 flex flex-col gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950 sm:flex-row sm:items-center sm:justify-between"
    >
      <p className="mb-0 max-w-prose">
        <span className="font-semibold">Your leads and clients are hidden for now.</span> Nothing is
        lost. Your account uses two-step sign-in and this session has not entered a code yet.
      </p>
      <Button
        className="min-h-[44px] shrink-0"
        onClick={() => {
          // What was read without the code is empty: read it again afterwards.
          void queryClient.invalidateQueries({ refetchType: 'none' });
          navigate('/auth/mfa');
        }}
      >
        Enter your code
      </Button>
    </div>
  );
}
