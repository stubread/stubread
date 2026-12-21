// Narrative writer. Default: deterministic template (no LLM key needed).
// The LLM path (stage 4) receives ONLY sanitized facts + findings and may not change the verdict.
import { BANNED_WORDS } from './rules.mjs';

/** Strip anything a token creator controls down to a short, inert label. */
export function sanitizeLabel(s, max = 40) {
  if (s == null) return null;
  return String(s).normalize('NFKC').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[<>`{}\[\]]/g, '').slice(0, max);
}

export function templateNarrative(intent, facts, evaluation) {
  const name = sanitizeLabel(facts.token?.symbol) || 'This address';
  const flags = evaluation.findings.filter((x) => x.level === 'flag');
  const lead = {
    contract_risk: flags.length ? `${name}: ${flags.length} thing${flags.length > 1 ? 's' : ''} a privileged account can still do.` : `${name}: no privileged powers showed up in the standard checks.`,
    renounce_status: `${name}: ${evaluation.verdict.text.toLowerCase()}.`,
    holder_concentration: `${name}: ${evaluation.verdict.text.toLowerCase()}.`,
    deployer: `${name}: ${evaluation.verdict.text.toLowerCase()}.`,
    wallet_history: `Wallet: ${evaluation.verdict.text.toLowerCase()}.`,
  }[intent];
  const body = evaluation.findings.slice(0, 3).map((x) => x.text).join(' ');
  const text = `${lead} ${body} Read at block ${Number(facts.block).toLocaleString('en-US')}.`;
  if (BANNED_WORDS.test(text)) throw new Error('narrative used a banned word');
  return text;
}
