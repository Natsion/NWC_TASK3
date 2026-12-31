import { useEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { BookOpen, Database, ListChecks, Scale, ShieldCheck } from 'lucide-react'
import { api, useWorkspace } from './ui'

type Ruleset = {
  validation: Record<string, number>
  matching: Record<string, number>
  priorities: Record<string, string[]>
  weights: Record<string, number>
}
export function Rules() {
  const { data, reviewer, saveReviewer } = useWorkspace()
  const [name, changeName] = useState(reviewer)
  const cleaned = name.trim().replace(/\s+/g, ' ')
  const invalid = !cleaned || cleaned.toLowerCase() === 'verity'
  const [rules, set] = useState<Ruleset>()
  const [error, fail] = useState('')
  const location = useLocation()
  useEffect(() => {
    api('/api/rules')
      .then(set)
      .catch((e) => fail(e.message))
  }, [])
  useEffect(() => {
    if (rules && location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView()
  }, [rules, location])
  if (!rules) return <div className="empty">{error || 'Reading workspace rules…'}</div>
  const { validation: v, matching: m, priorities, weights } = rules
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Settings</h1>
          <p>Workspace configuration and the rules behind each decision.</p>
        </div>
      </div>
      <div className="rule-grid">
        <section className="panel">
          <h2>
            <Database /> Local workspace
          </h2>
          <p>
            Verity keeps source rows and decisions in SQLite on this computer. Choose the name recorded
            for future edits and reviews from this browser.
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (!invalid) saveReviewer(cleaned)
            }}
          >
            <label htmlFor="reviewer" className="font-medium text-sm">
              Reviewer name
            </label>
            <div className="flex gap-2 mt-2">
              <input
                id="reviewer"
                maxLength={64}
                autoComplete="off"
                className="flex-1"
                value={name}
                onChange={(e) => changeName(e.target.value)}
              />
              <button className="btn primary" disabled={invalid || cleaned === reviewer}>
                Save
              </button>
            </div>
            {invalid && <p role="alert">Enter a name other than Verity.</p>}
          </form>
        </section>
        <section className="panel">
          <h2>
            <ShieldCheck /> Explanations
          </h2>
          <h3>{data.ai ? 'OpenAI enabled' : 'Rule-based guidance'}</h3>
          <p>
            {data.ai
              ? 'OpenAI receives summary counts or selected evidence for read-only recommendations. Local rules take over when the service is unavailable.'
              : 'Local rules explain every decision. Set OPENAI_API_KEY on the server and restart to enable optional AI explanations.'}
          </p>
          <p>Suggestions never change a record without your approval.</p>
        </section>
      </div>
      <div id="rules" className="page-heading">
        <h2>Rules guide</h2>
      </div>
      <div className="rule-grid">
        <section className="panel" id="formula">
          <h2>
            <Scale /> Quality scoring
          </h2>
          <p>
            Each record starts at 100. Subtract the highest unresolved penalty per field and one
            duplicate penalty per affected record. The minimum is zero.
          </p>
          {Object.entries({
            'Invalid value, critical': 30,
            'Missing required field': 15,
            'Unresolved duplicate': 15,
            'Suspicious value or malformed ZIP': 10,
            'Missing optional field': 5,
          }).map(([k, n]) => (
            <div className="rule-row" key={k}>
              {k}
              <b>−{n}</b>
            </div>
          ))}
          <p>
            Before processing, subtract 2 more points per field needing standardization, up to 10. The
            score is the mean across active records, including rejected rows and excluding merged copies.
          </p>
          <p>
            Completeness measures filled required and mapped optional cells. Validity, consistency and
            uniqueness measure records free of invalid values, suspicious values and open matches,
            respectively.
          </p>
        </section>
        <section className="panel">
          <h2>
            <ListChecks /> Validation
          </h2>
          <h3>Standardize automatically</h3>
          <p>
            Fix spacing, case, known abbreviations, number formats and unambiguous dates. Preserve all
            original cells. Never infer a ZIP from a city.
          </p>
          <h3>Send for review</h3>
          <p>
            Flag uncertain dates and missing values. Check prices outside ${v.price_min.toLocaleString()}
            –${v.price_max.toLocaleString()}, areas outside {v.square_feet_min}–
            {v.square_feet_max.toLocaleString()} sq ft, prices per sq ft outside ${v.price_per_sqft_min}
            –${v.price_per_sqft_max.toLocaleString()}, and room counts above {v.beds_max}.
          </p>
          <p>
            For {v.min_comparables} or more listings in a city and state, flag prices differing from the
            median by more than the larger of {v.mad_multiplier} scaled median absolute deviations or{' '}
            {v.relative_floor * 100}% of the median.
          </p>
          <h3>Quarantine</h3>
          <p>
            Exclude missing addresses, impossible numbers, invalid calendar dates and rejected
            corrections from trusted exports. A manual edit triggers fresh checks.
          </p>
        </section>
        <section className="panel">
          <h2>
            <ListChecks /> Duplicate evidence
          </h2>
          <p>
            Compare house numbers within a city or ZIP. Conflicting units, state codes, street directions
            and suffixes block a match. RapidFuzz checks street spelling.
          </p>
          {Object.entries(weights).map(([signal, w]) => (
            <div key={signal} className="rule-row">
              {signal}
              <b>{w} pts</b>
            </div>
          ))}
          <p>
            Scores of {m.possible}+ are possible matches, {m.high}+ are high confidence and {m.very_high}
            + are very high. Every merge needs approval. Connected pairs count as a single group.
          </p>
        </section>
        <section className="panel">
          <h2>
            <BookOpen /> Source priorities
          </h2>
          <p>
            When evidence supports a recommendation, prefer the first eligible source for each field.
          </p>
          {Object.entries(priorities).map(([field, list]) => (
            <div key={field}>
              <h3>{field}</h3>
              <p>{list.join(' → ')}</p>
            </div>
          ))}
          <p>
            Verify flagged and conflicting values, unknown sources and differences above{' '}
            {100 * m.max_relative_difference}% for price or area. Require a usable date within{' '}
            {m.price_age_days} days for asking price and {m.property_age_days} days for property details.
          </p>
        </section>
      </div>
    </>
  )
}
