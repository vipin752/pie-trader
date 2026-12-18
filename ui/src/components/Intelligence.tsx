import React, { useState } from 'react';
import { pieApi, type AiAnswer } from '../services/pieApiClient';
import { Card, Chip, Page } from './Look';
import { usePolling } from './TradingDesk';

const SUGGESTED = ['Why is there no trade now?', 'How may the next market day open?', 'Explain the liquidity map', 'How much can I still lose today?', 'What are my results after charges?', 'Which plan was chosen, and why not 1:10?', 'What evidence is missing?', 'Have these rules worked before?'];
const FACTS: Record<string, string> = { desk: 'money and positions', plays: 'side and setups', charts: 'liquidity map', outlook: 'last close', journal: 'journal' };

/** Asks about the owner's own figures. It explains and can do nothing. */
export const Intelligence: React.FC = () => {
  const ai = usePolling(pieApi.getAi, true, 30_000);
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [said, setSaid] = useState<{ question: string; answer: AiAnswer }[]>([]);
  const ask = async (text: string) => {
    if (!text.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      const answer = await pieApi.askAi(text.trim());
      setSaid((s) => [{ question: text.trim(), answer }, ...s]);
      setQuestion('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No answer. Try again.');
    }
    setBusy(false);
  };
  return (
    <Page title="PIE Intelligence" aside={ai.value && <Chip tone={ai.value.model ? 'up' : 'warn'}>{ai.value.model ? `AI model: ${ai.value.model}` : 'No AI model: answers by fixed rules'}</Chip>}>
      <Card id="ask-title" title="Ask about your market, setups, money and results">
        <form onSubmit={(e) => { e.preventDefault(); void ask(question); }} className="flex flex-wrap gap-3">
          <label className="min-w-0 flex-1 basis-60"><span className="sr-only">Question</span><input value={question} maxLength={500} onChange={(e) => setQuestion(e.target.value)} placeholder="Why is there no trade now?" className="min-h-[44px] w-full rounded-lg border border-edge bg-field px-3" /></label>
          <button type="submit" disabled={busy || !question.trim()} className="min-h-[44px] rounded-lg bg-brand px-5 font-semibold text-white cursor-pointer hover:bg-brand-strong disabled:opacity-60">{busy ? 'Reading…' : 'Ask'}</button>
        </form>
        <div className="flex flex-wrap gap-2">{SUGGESTED.map((s) => <button key={s} type="button" disabled={busy} onClick={() => void ask(s)} className="min-h-[44px] rounded-lg border border-line px-3 text-left text-soft cursor-pointer hover:bg-raised hover:text-ink disabled:opacity-60">{s}</button>)}</div>
        {error && <p role="alert" className="text-down">{error}</p>}
        <p className="text-xs text-soft">It only explains what PIE Trader has stored. It cannot order, change a limit or see your broker login. The model runs on your own computer, so your figures do not leave it.</p>
      </Card>
      <div aria-live="polite" className="space-y-4">
        {said.map(({ question: q, answer: a }, i) => (
          <article key={said.length - i} className="card space-y-3 p-4 text-sm sm:p-5">
            <div className="flex flex-wrap items-start justify-between gap-3"><h2 className="text-base font-bold">{q}</h2><Chip tone={a.from === 'MODEL' ? 'accent' : 'soft'}>{a.from === 'MODEL' ? `Written by ${a.model}` : 'Written by fixed rules'}</Chip></div>
            <p className="max-w-[75ch] whitespace-pre-line leading-relaxed">{a.text}</p>
            <p className="text-xs text-soft">{a.note} Read from: {a.facts.map((f) => FACTS[f] ?? f).join(', ') || 'nothing, because no part answered'}.</p>
          </article>
        ))}
      </div>
    </Page>
  );
};
