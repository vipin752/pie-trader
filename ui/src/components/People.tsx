import React, { useEffect, useState } from 'react';
import { pieApi, type PeopleList, type Person, type Role } from '../services/pieApiClient';

const STATE: Record<Person['state'], string> = {
  INVITED: 'Invited, not registered yet',
  JOINING: 'Email not confirmed yet',
  ACTIVE: 'Active',
  REMOVED: 'Removed',
};
const ROLE: Record<Role, string> = { USER: 'User', DEVELOPER: 'Developer', QA: 'QA' };
const BUTTON = 'min-h-[44px] rounded-lg border border-slate-300 dark:border-slate-600 px-3 font-medium cursor-pointer disabled:opacity-60';
const FIELD = 'min-h-[44px] rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-[#0B1120] px-3';

const RoleChoice: React.FC<{ value: Role; label?: string; disabled: boolean; onChange: (role: Role) => void }> = ({ value, label, disabled, onChange }) => (
  <select value={value} aria-label={label} disabled={disabled} onChange={(e) => onChange(e.target.value as Role)} className={FIELD}>
    {(Object.keys(ROLE) as Role[]).map((role) => <option key={role} value={role}>{ROLE[role]}</option>)}
  </select>
);

const Switch: React.FC<{ checked: boolean; disabled: boolean; onChange: (on: boolean) => void; title: string; note: string }> = ({ checked, disabled, onChange, title, note }) => (
  <label className="flex min-h-[44px] items-start gap-3 cursor-pointer">
    <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 h-5 w-5 shrink-0" />
    <span><span className="font-medium">{title}</span><span className="block text-slate-600 dark:text-slate-300">{note}</span></span>
  </label>
);

/** The owner decides who may register, what they are, and who may connect a broker. Kept in the database. */
export const People: React.FC<{ ownerEmail: string }> = ({ ownerEmail }) => {
  const [list, setList] = useState<PeopleList | null>(null);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('DEVELOPER');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    pieApi.getPeople().then(setList, (err: Error) => setError(err.message));
  }, []);

  const change = async (work: () => Promise<PeopleList & { emailed?: boolean }>, done: (emailed?: boolean) => string) => {
    setBusy(true);
    setError('');
    setNote('');
    try {
      const answer = await work();
      setList(answer);
      setNote(done(answer.emailed));
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not work. Try again.');
      return false;
    } finally {
      setBusy(false);
    }
  };
  const invite = (who: string, as: Role) =>
    change(() => pieApi.invitePerson(who, as), (emailed) => (emailed ? `${who} is invited. We sent them the link.` : `${who} may join now. The email could not be sent, so send them the link yourself.`));

  return (
    <section aria-labelledby="people-title" className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-5 space-y-5 text-sm">
      <div>
        <h2 id="people-title" className="font-display text-lg font-bold">Who can use PIE Trader</h2>
        <p className="text-slate-600 dark:text-slate-300">Everyone confirms their email with a code. Without a broker account they can look, but not trade. Your own broker tools are never shown to them.</p>
      </div>
      {list && (
        <div className="space-y-3">
          <Switch
            checked={list.openRegistration} disabled={busy} title="Anyone can register"
            note="Off: only the people you add below."
            onChange={(on) => void change(() => pieApi.changePeopleSettings({ openRegistration: on }), () => (on ? 'Anyone can register now.' : 'Only people you add can register now.'))}
          />
          <Switch
            checked={list.brokerForEveryone} disabled={busy} title="Testing is over: everyone can connect a broker"
            note="Off: only the people you allow below."
            onChange={(on) => void change(() => pieApi.changePeopleSettings({ brokerForEveryone: on }), () => (on ? 'Everyone can connect a broker now.' : 'Only people you allow can connect a broker now.'))}
          />
        </div>
      )}
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={async (e) => {
          e.preventDefault();
          if (await invite(email.trim().toLowerCase(), role)) setEmail('');
        }}
      >
        <label className="flex-1 min-w-[220px] font-medium">
          Email
          <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" className={`block mt-1 w-full ${FIELD}`} />
        </label>
        <label className="font-medium">
          Role
          <span className="block mt-1"><RoleChoice value={role} disabled={busy} onChange={setRole} /></span>
        </label>
        <button type="submit" disabled={busy} className="min-h-[44px] rounded-lg bg-sky-700 px-4 font-semibold text-white cursor-pointer disabled:opacity-60">Add</button>
      </form>
      {note && <p role="status" className="text-emerald-700 dark:text-emerald-300">{note}</p>}
      {error && <p role="alert" className="text-rose-700 dark:text-rose-300">{error}</p>}
      {!list && !error && <p>Loading…</p>}
      {list && (
        <ul className="divide-y divide-slate-200 dark:divide-slate-800">
          {list.people.map((p) => (
            <li key={p.email} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <span className="min-w-0 break-words">
                <span className="font-medium">{p.name || p.email}</span>
                <span className="block text-xs text-slate-600 dark:text-slate-300">{p.name && `${p.email} · `}{p.email === ownerEmail ? 'You, the owner' : STATE[p.state]}</span>
              </span>
              {p.email !== ownerEmail && p.state === 'REMOVED' && (
                <button type="button" disabled={busy} onClick={() => void invite(p.email, p.role)} aria-label={`Allow ${p.email} again`} className={BUTTON}>Allow again</button>
              )}
              {p.email !== ownerEmail && p.state !== 'REMOVED' && (
                <span className="flex flex-wrap items-center gap-3">
                  {!list.brokerForEveryone && (
                    <label className="flex min-h-[44px] items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox" checked={p.brokerAllowed} disabled={busy} aria-label={`${p.email} may connect a broker`} className="h-5 w-5"
                        onChange={(e) => {
                          const on = e.target.checked;
                          void change(() => pieApi.changePerson(p.email, { brokerAllowed: on }), () => `${p.email} ${on ? 'may connect a broker now' : 'may only look now'}.`);
                        }}
                      />
                      Broker
                    </label>
                  )}
                  <RoleChoice
                    value={p.role} label={`Role of ${p.email}`} disabled={busy}
                    onChange={(as) => void change(() => pieApi.changePerson(p.email, { role: as }), () => `${p.email} is now tagged ${ROLE[as]}.`)}
                  />
                  <button type="button" disabled={busy} onClick={() => void change(() => pieApi.removePerson(p.email), () => `${p.email} can no longer sign in.`)} aria-label={`Remove ${p.email}`} className={BUTTON}>Remove</button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
};
