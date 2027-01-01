'use client';
import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { useAuth } from '../lib/authContext';
export function Settings() {
  const { user, refreshUser } = useAuth();
  const [message, show] = useState('');
  const admin = user?.role === 'admin';
  return (
    <div className="p-6 lg:p-10 max-w-2xl space-y-6">
      <h2 className="text-2xl font-semibold">Workspace settings</h2>
      <form
        className="toolcard"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await api.rename(String(new FormData(e.currentTarget).get('name')));
            await refreshUser();
            show('Workspace name saved.');
          } catch (err) {
            show((err as Error).message);
          }
        }}
      >
        <label>
          Workspace name
          <input
            required
            name="name"
            defaultValue={user?.organization}
            minLength={2}
            maxLength={120}
            readOnly={!admin}
          />
        </label>
        {admin && <button>Save changes</button>}
      </form>
      <section className="toolcard">
        <h3 className="font-semibold">{user?.name}</h3>
        <p>{user?.email}</p>
        <button
          onClick={async () => {
            try {
              await api.auth.recover(user!.email);
              show('Check your inbox for a reset link.');
            } catch (err) {
              show((err as Error).message);
            }
          }}
        >
          Email password reset link
        </button>
      </section>
      <p role="status">{message}</p>
    </div>
  );
}
export function Stock({
  id,
  edit,
  onChange,
}: {
  id: string;
  edit: boolean;
  onChange: (item: any) => void;
}) {
  const [rows, load] = useState<any[]>([]);
  const [error, warn] = useState('');
  const retryKey = useRef<string | null>(null);
  const [busy, wait] = useState(false);
  const refresh = () =>
    api
      .stock(id)
      .then((r) => load(r.data))
      .catch((e) => warn(e.message));
  useEffect(() => {
    void refresh();
  }, [id]);
  return (
    <section className="toolcard">
      <h3 className="font-bold">Stock movements</h3>
      {edit && (
        <form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            const form = e.currentTarget;
            const data = new FormData(form);
            wait(true);
            warn('');
            try {
              retryKey.current ??= crypto.randomUUID();
              const r = await api.adjust(id, Number(data.get('delta')), String(data.get('reason')),retryKey.current);
              retryKey.current = null;
              form.reset();
              onChange(r.data);
              await refresh();
            } catch (err) {
              warn((err as Error).message);
            } finally {
              wait(false);
            }
          }}
        >
          <label>
            Change in quantity
            <input
              name="delta"
              type="number"
              step="any"
              placeholder="+10 received or -5 used"
              required
            />
          </label>
          <label>
            Reason
            <input name="reason" minLength={2} maxLength={150} required />
          </label>
          <button disabled={busy}>Record change</button>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      {rows.map((row, i) => (
        <div key={i} className="flex justify-between gap-2 border-t border-gray-100 pt-2 text-xs">
          <span>
            {new Date(row.stamp).toLocaleDateString()} · {row.reason}
          </span>
          <b>
            {Number(row.delta) > 0 ? '+' : ''}
            {row.delta} → {row.balance}
          </b>
        </div>
      ))}
    </section>
  );
}
