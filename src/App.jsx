import { useState, useReducer, useEffect } from 'react'
import {
  LineChart, Line, BarChart, Bar, Cell,
  XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
} from 'recharts'
import './App.css'
import { supabase } from './supabase'

// ═══════════════════════════════════════════════════════════════
// CONSTANTS
// ═══════════════════════════════════════════════════════════════

const STORAGE_KEY = 'fitness-v2'
const TODAY = new Date().toLocaleDateString('en-CA') // YYYY-MM-DD in local time

const MUSCLE_META = {
  chest:      { label: 'Chest',       color: '#ef4444' },
  back:       { label: 'Back',        color: '#3b82f6' },
  shoulders:  { label: 'Shoulders',   color: '#a855f7' },
  biceps:     { label: 'Biceps',      color: '#f97316' },
  triceps:    { label: 'Triceps',     color: '#eab308' },
  quads:      { label: 'Quads',       color: '#22c55e' },
  hamstrings: { label: 'Hamstrings',  color: '#06b6d4' },
  glutes:     { label: 'Glutes',      color: '#ec4899' },
  core:       { label: 'Core',        color: '#64748b' },
}

const MUSCLE_KEYWORDS = {
  chest:      ['bench', 'chest press', 'pushup', 'push-up', 'fly', 'decline', 'incline', 'pec'],
  back:       ['row', 'pulldown', 'pull-up', 'pullup', 'lat ', 'bent over', '1.5 row'],
  shoulders:  ['lateral raise', 'front raise', 'overhead', 'delt', 'shoulder press'],
  biceps:     ['curl', 'bicep'],
  triceps:    ['tricep', 'pushdown', 'kickback', 'dip', 'skull'],
  quads:      ['squat', 'lunge', 'leg press', 'leg extension', 'reverse lunge', 'deficit reverse'],
  hamstrings: ['romanian', 'rdl', 'leg curl', 'stiff', 'hamstring', 'staggered deadlift', 'eccentric romanian'],
  glutes:     ['glute bridge', 'hip thrust', 'glute'],
  core:       ['plank', 'crunch', 'ab ', 'core', 'sit-up'],
}

const KNOWN_EXERCISES = [
  'Eccentric Romanian Deadlift', 'Bent Over Neutral Grip Row', 'Decline Floor Chest Press',
  'Eccentric Bicep Curl', 'Glute Bridge', '1.5 Row', 'Kickback', 'Deficit Pushups',
  'Staggered Deadlift', 'Deficit Reverse Lunge', 'Bench Press', 'Lat Pulldown',
  'Overhead Press', 'Lateral Raise', 'Front Squat', 'Romanian Deadlift',
  'Hip Thrust', 'Cable Row', 'Incline Dumbbell Press', 'Skull Crusher',
]

// Prompt for Claude Vision to parse Ladder screenshots
const SCREENSHOT_PROMPT = `You are parsing a Ladder fitness app workout screenshot. Extract all strength/resistance exercises and their sets.

Skip warmup/mobility sections (e.g. "Energy Flow", "Hamstring Sweep", "Deep Squat Hold", "Butt Kicks", stretches).

Return ONLY a JSON array. Each item:
- name: exercise name (string)
- sets: array of { reps (number), weight (number, lbs, 0 if bodyweight), effort (number as integer percentage, null if AMRAP or missing) }

Return ONLY valid JSON, no markdown, no explanation.

Example:
[{"name":"Split Squat Right","sets":[{"reps":8,"weight":40,"effort":70},{"reps":6,"weight":45,"effort":80}]}]`

// ═══════════════════════════════════════════════════════════════
// DEFAULT STATE — starts empty, populated via Ladder import
// ═══════════════════════════════════════════════════════════════

const DEFAULT_STATE = {
  workouts:         [],
  nutrition:        {},
  bodyWeight:       [],
  goals: { calories: 2400, protein: 180, carbs: 240, fat: 70, water: 4 },
  streak:           30,
  streakInitialized: true,
  apiKey:           '',
}

// ═══════════════════════════════════════════════════════════════
// UTILS
// ═══════════════════════════════════════════════════════════════

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return DEFAULT_STATE
    const stored = JSON.parse(raw)
    const merged = { ...DEFAULT_STATE, ...stored }
    // Migration: if streak was never explicitly set, initialize to 30
    if (!stored.streakInitialized) {
      merged.streak = 30
      merged.streakInitialized = true
    }
    return merged
  } catch { return DEFAULT_STATE }
}

function saveState(s) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(s)) } catch {}
}

let _supabaseTimer = null
function saveToSupabase(s) {
  clearTimeout(_supabaseTimer)
  _supabaseTimer = setTimeout(async () => {
    try {
      await supabase.from('user_data').upsert({ id: 'dan', state: s, updated_at: new Date().toISOString() })
    } catch (e) { console.error('Supabase save:', e) }
  }, 1500)
}

function detectMuscleGroup(name) {
  const lower = name.toLowerCase()
  for (const [group, kws] of Object.entries(MUSCLE_KEYWORDS)) {
    if (kws.some(k => lower.includes(k))) return group
  }
  return 'back'
}

function getGreeting() {
  const h = new Date().getHours()
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'
}

function getWeekStart() {
  const d = new Date(TODAY)
  const day = d.getDay()
  const diff = d.getDate() - day + (day === 0 ? -6 : 1)
  return new Date(d.setDate(diff)).toISOString().split('T')[0]
}

function getWeeklySetsByMuscle(workouts) {
  const weekStart = getWeekStart()
  const counts = {}
  for (const w of workouts) {
    if (w.date < weekStart) continue
    for (const ex of w.exercises) {
      const g = ex.muscleGroup || 'other'
      counts[g] = (counts[g] || 0) + ex.sets.length
    }
  }
  return counts
}

function getWeeklyVolumeHistory(workouts) {
  const weeks = {}
  for (const w of workouts) {
    const d = new Date(w.date)
    const day = d.getDay()
    const diff = d.getDate() - day + (day === 0 ? -6 : 1)
    const monday = new Date(d)
    monday.setDate(diff)
    const key = monday.toISOString().split('T')[0]
    if (!weeks[key]) weeks[key] = 0
    for (const ex of w.exercises) weeks[key] += ex.sets.length
  }
  return Object.entries(weeks)
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-8)
    .map(([date, sets]) => ({
      week: new Date(date).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
      sets,
      key: date,
    }))
}

function getAllPRs(workouts) {
  const prs = {}
  for (const w of workouts) {
    for (const ex of w.exercises) {
      for (const set of ex.sets) {
        if (set.weight > 0) {
          if (!prs[ex.name] || set.weight > prs[ex.name].weight) {
            prs[ex.name] = { weight: set.weight, date: w.date, muscleGroup: ex.muscleGroup }
          }
        }
      }
    }
  }
  return Object.entries(prs)
    .map(([name, d]) => ({ name, ...d }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

// Ladder copies its table one cell per line (not tab-separated).
// Row layout: Date, Time, Equipment, Effort%, Reps, Weight lb, 1RM Est lb, [Distance --], [Energy --]
function parseLadderPaste(text) {
  const lines = text.trim().split('\n').map(l => l.trim()).filter(Boolean)

  // If any line contains a tab it's the old tab-separated format
  if (lines.some(l => l.includes('\t'))) {
    return parseTabFormat(lines)
  }
  return parseNewlineFormat(lines)
}

function parseTabFormat(lines) {
  const sets = []
  for (const line of lines) {
    const cols = line.split(/\t/).map(c => c.trim())
    if (cols.length < 5 || /^date$/i.test(cols[0])) continue
    const [dateStr, , equipment, effortStr, repsStr, weightStr, oneRmStr] = cols
    const date = parseDateStr(dateStr)
    if (!date) continue
    sets.push({
      date,
      equipment: (equipment || '').replace(/\s*[◇⬦]\s*$/, '').trim() || 'Unknown',
      effort: parseVal(effortStr),
      reps: parseVal(repsStr),
      weight: parseVal(weightStr),
      oneRmEst: parseVal(oneRmStr),
    })
  }
  return sets
}

function parseNewlineFormat(lines) {
  // Each row starts with a date (M/D/YY). Collect values until the next date.
  const sets = []
  let i = 0
  while (i < lines.length) {
    const date = parseDateStr(lines[i])
    if (!date) { i++; continue }
    i++ // consume date

    // Time: e.g. "30s" — skip it
    if (i < lines.length && /^\d+s$/i.test(lines[i])) i++

    // Equipment: e.g. "Dumbbells" or "Barbell"
    const equipment = i < lines.length ? lines[i++].replace(/\s*[◇⬦]\s*$/, '').trim() : 'Unknown'

    // Effort: e.g. "80%" or "100%"
    const effort = i < lines.length ? parseVal(lines[i++]) : null

    // Reps: plain integer
    const reps = i < lines.length ? parseVal(lines[i++]) : null

    // Weight: e.g. "45lb"
    const weight = i < lines.length ? parseVal(lines[i++]) : null

    // 1RM Est: e.g. "54lb"
    const oneRmEst = i < lines.length ? parseVal(lines[i++]) : null

    // Skip trailing "--" values (Distance, Energy)
    while (i < lines.length && (lines[i] === '--' || lines[i] === '')) i++

    if (reps != null) {
      sets.push({ date, equipment, effort, reps, weight: weight ?? 0, oneRmEst })
    }
  }
  return sets
}

function parseDateStr(str) {
  const m = (str || '').match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/)
  if (!m) return null
  const [, mo, d, y] = m
  const year = y.length === 2 ? '20' + y : y
  return `${year}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`
}

function parseVal(str) {
  if (!str || str === '--') return null
  return parseFloat(str.replace(/[^\d.]/g, '')) || null
}

// Parse a full Ladder daily journal paste — multiple exercises on the same day.
// Text lines that aren't dates/values are treated as exercise names.
// Sets with no valid reps are included as AMRAP (reps: null).
function parseDailySession(text) {
  const lines = text.trim().split('\n').map(l => l.trim()).filter(Boolean)
  const exercises = []
  let currentName = null
  let currentSets = []

  const flush = () => {
    if (currentName && currentSets.length > 0) {
      exercises.push({
        name: currentName,
        sets: currentSets,
        muscleGroup: detectMuscleGroup(currentName),
      })
    }
  }

  let i = 0
  while (i < lines.length) {
    const line = lines[i]

    // Date line → parse a set block
    if (parseDateStr(line)) {
      i++ // consume date
      if (i < lines.length && /^\d+s$/i.test(lines[i])) i++ // skip time
      // Equipment line (may have ◇ suffix)
      if (i < lines.length && !/^[\d.]+(%|lb|lbs)?$/.test(lines[i]) && lines[i] !== '--') i++
      const effort = i < lines.length ? parseVal(lines[i++]) : null
      const reps   = i < lines.length ? parseVal(lines[i++]) : null
      const weight = i < lines.length ? parseVal(lines[i++]) : null
      i++ // skip 1RM
      while (i < lines.length && (lines[i] === '--' || /^[\d.]+(%|lb|lbs)?$/.test(lines[i]))) i++
      if (currentName) {
        currentSets.push({ reps, weight: weight ?? 0, effort })
      }
      continue
    }

    // Pure value / "--" line — skip (belongs to a set we already consumed, or a stray)
    if (/^[\d.]+(%|lb|lbs)?$/.test(line) || line === '--' || /^\d+s$/i.test(line)) {
      i++; continue
    }

    // Text line → new exercise name (or section header)
    flush()
    currentName = line
    currentSets = []
    i++
  }

  flush()
  return exercises
}

function mergeWorkoutSets(workouts, exerciseName, muscleGroup, sets) {
  const updated = workouts.map(w => ({
    ...w,
    exercises: w.exercises.map(e => ({ ...e, sets: [...e.sets] })),
  }))
  const byDate = {}
  for (const set of sets) {
    if (!byDate[set.date]) byDate[set.date] = []
    byDate[set.date].push(set)
  }
  for (const [date, dateSets] of Object.entries(byDate)) {
    let workout = updated.find(w => w.date === date)
    if (!workout) {
      workout = { id: `w-${Date.now()}-${date}`, date, exercises: [] }
      updated.push(workout)
    }
    let exercise = workout.exercises.find(e => e.name === exerciseName)
    if (!exercise) {
      exercise = { name: exerciseName, muscleGroup, sets: [] }
      workout.exercises.push(exercise)
    }
    exercise.sets = [...exercise.sets, ...dateSets]
  }
  return updated.sort((a, b) => b.date.localeCompare(a.date))
}

// Merge a full session (multiple exercises) into a single date's workout
function mergeSession(workouts, date, exercises) {
  const updated = workouts.map(w => ({
    ...w,
    exercises: w.exercises.map(e => ({ ...e, sets: [...e.sets] })),
  }))
  let workout = updated.find(w => w.date === date)
  if (!workout) {
    workout = { id: `w-${Date.now()}`, date, exercises: [] }
    updated.push(workout)
  }
  for (const ex of exercises) {
    let exercise = workout.exercises.find(e => e.name === ex.name)
    if (!exercise) {
      exercise = { name: ex.name, muscleGroup: ex.muscleGroup, sets: [] }
      workout.exercises.push(exercise)
    }
    exercise.sets = [...exercise.sets, ...ex.sets]
  }
  return updated.sort((a, b) => b.date.localeCompare(a.date))
}

function reducer(state, action) {
  let next
  switch (action.type) {
    case 'UPDATE_NUTRITION':
      next = {
        ...state,
        nutrition: {
          ...state.nutrition,
          [action.date]: { ...(state.nutrition[action.date] || {}), ...action.updates },
        },
      }
      break
    case 'IMPORT_SETS':
      next = {
        ...state,
        workouts: mergeWorkoutSets(state.workouts, action.exerciseName, action.muscleGroup, action.sets),
      }
      break
    case 'IMPORT_SESSION':
      next = {
        ...state,
        workouts: mergeSession(state.workouts, action.date, action.exercises),
        streak: action.bumpStreak ? state.streak + 1 : state.streak,
      }
      break
    case 'SET_STREAK':
      next = { ...state, streak: action.streak, streakInitialized: true }
      break
    case 'SET_API_KEY':
      next = { ...state, apiKey: action.apiKey }
      break
    case 'LOAD_REMOTE':
      next = { ...DEFAULT_STATE, ...action.state }
      break
    default:
      return state
  }
  saveState(next)
  if (action.type !== 'LOAD_REMOTE') saveToSupabase(next)
  return next
}

// ═══════════════════════════════════════════════════════════════
// ICONS
// ═══════════════════════════════════════════════════════════════

function HomeIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 10.5L12 3l9 7.5V21a1 1 0 01-1 1H4a1 1 0 01-1-1V10.5z" />
      <path d="M9 22V12h6v10" />
    </svg>
  )
}

function DumbbellIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <rect x="1.5" y="10" width="4" height="4" rx="1" />
      <rect x="18.5" y="10" width="4" height="4" rx="1" />
      <rect x="5.5" y="8" width="4" height="8" rx="1" />
      <rect x="14.5" y="8" width="4" height="8" rx="1" />
      <line x1="9.5" y1="12" x2="14.5" y2="12" />
    </svg>
  )
}

function LeafIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 22C12 22 4 17 4 9.5a8 8 0 0116 0C20 17 12 22 12 22z" />
      <line x1="12" y1="13" x2="12" y2="22" />
    </svg>
  )
}

function ChartIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="3 17 8 12 12 16 17 10 21 13" />
      <line x1="3" y1="21" x2="21" y2="21" />
    </svg>
  )
}

// ═══════════════════════════════════════════════════════════════
// PRIMITIVE COMPONENTS
// ═══════════════════════════════════════════════════════════════

function ActivityRing({ size = 120, strokeWidth = 10, progress = 0, color = '#22c55e' }) {
  const r = (size - strokeWidth) / 2
  const circ = 2 * Math.PI * r
  const offset = circ - circ * Math.min(progress, 1)
  return (
    <svg width={size} height={size} style={{ transform: 'rotate(-90deg)', display: 'block' }}>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--surface-2)" strokeWidth={strokeWidth} />
      <circle
        cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color}
        strokeWidth={strokeWidth} strokeLinecap="round"
        strokeDasharray={circ} strokeDashoffset={offset}
        style={{ transition: 'stroke-dashoffset 1s cubic-bezier(0.4,0,0.2,1)' }}
      />
    </svg>
  )
}

function ProgressBar({ progress, color = '#22c55e', height = 5 }) {
  return (
    <div style={{ height, background: 'var(--surface-2)', borderRadius: height / 2, overflow: 'hidden' }}>
      <div style={{
        height: '100%', width: `${Math.min(progress * 100, 100)}%`,
        background: color, borderRadius: height / 2,
        transition: 'width 0.7s cubic-bezier(0.4,0,0.2,1)',
      }} />
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════
// WATER TRACKER
// ═══════════════════════════════════════════════════════════════

function WaterGlass({ filled }) {
  return (
    <svg viewBox="0 0 28 40" width="40" height="52" fill="none">
      {/* Bottle body */}
      <path
        d="M9 8 L6 35 Q6 37 8.5 37 L19.5 37 Q22 37 22 35 L19 8 Z"
        stroke={filled ? 'var(--green)' : 'var(--border)'}
        fill={filled ? 'rgba(34,197,94,0.15)' : 'transparent'}
        strokeWidth="1.5" strokeLinejoin="round"
      />
      {/* Bottle neck */}
      <path
        d="M11 8 L11 4 Q11 3 14 3 Q17 3 17 4 L17 8"
        stroke={filled ? 'var(--green)' : 'var(--border)'}
        fill={filled ? 'rgba(34,197,94,0.15)' : 'transparent'}
        strokeWidth="1.5" strokeLinejoin="round"
      />
      {/* Water line when filled */}
      {filled && <line x1="7.5" y1="22" x2="20.5" y2="22" stroke="rgba(34,197,94,0.4)" strokeWidth="1" />}
    </svg>
  )
}

function WaterTracker({ count, goal = 8, onChange }) {
  const [popped, setPopped] = useState(null)
  const handleTap = (i) => {
    const next = i < count ? i : i + 1
    onChange(next)
    setPopped(i)
    setTimeout(() => setPopped(null), 400)
  }
  return (
    <div className="water-grid">
      {Array.from({ length: goal }, (_, i) => (
        <button
          key={i}
          className={`water-glass${i < count ? ' filled' : ''}${popped === i ? ' pop' : ''}`}
          onClick={() => handleTap(i)}
          title={`${(i + 1) * 32}oz`}
        >
          <WaterGlass filled={i < count} />
        </button>
      ))}
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════
// MUSCLE BALANCE
// ═══════════════════════════════════════════════════════════════

const TARGET_SETS = 8

function MuscleBalance({ workouts }) {
  const setsByMuscle = getWeeklySetsByMuscle(workouts)

  const rows = Object.entries(MUSCLE_META).map(([key, meta]) => ({
    key, ...meta, sets: setsByMuscle[key] || 0,
  })).sort((a, b) => b.sets - a.sets)

  const barColor = (sets) =>
    sets >= 6 ? 'var(--green)' : sets >= 3 ? 'var(--yellow)' : 'var(--red)'

  const statusLabel = (sets) =>
    sets >= 6 ? 'On track' : sets >= 3 ? 'Low' : 'Undertrained'

  return (
    <div className="muscle-balance">
      <div className="muscle-balance-header">
        <div className="muscle-balance-title">This Week</div>
        <div className="muscle-balance-hint">Target: {TARGET_SETS}+ sets</div>
      </div>
      {rows.map(g => (
        <div className="muscle-row" key={g.key}>
          <span className="muscle-name">{g.label}</span>
          <div className="muscle-bar-bg">
            <div
              className="muscle-bar-fill"
              style={{ width: `${Math.min((g.sets / TARGET_SETS) * 100, 100)}%`, background: barColor(g.sets) }}
            />
          </div>
          <div className="muscle-right">
            <span className="muscle-sets-count" style={{ color: barColor(g.sets) }}>{g.sets} sets</span>
          </div>
        </div>
      ))}
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════
// SESSION IMPORT SHEET  (free — paste from Ladder web journal)
// ═══════════════════════════════════════════════════════════════

function SessionImportSheet({ onClose, onImport }) {
  const [pastedText, setPastedText] = useState('')
  const [exercises, setExercises] = useState(null)
  const [selected, setSelected] = useState({})
  const [muscleOverrides, setMuscleOverrides] = useState({})
  const [parseError, setParseError] = useState('')

  const handleParse = () => {
    const result = parseDailySession(pastedText)
    if (result.length === 0) {
      setParseError('No exercises found. Make sure to copy the full journal including the set rows under each exercise.')
      return
    }
    setExercises(result)
    const sel = {}
    result.forEach((_, i) => { sel[i] = true })
    setSelected(sel)
    setParseError('')
  }

  const handleConfirm = () => {
    onImport(exercises
      .filter((_, i) => selected[i])
      .map(ex => ({ ...ex, muscleGroup: muscleOverrides[ex.name] || ex.muscleGroup }))
    )
    onClose()
  }

  const muscleOptions = Object.entries(MUSCLE_META).map(([k, v]) => ({ value: k, label: v.label }))
  const selectedCount = Object.values(selected).filter(Boolean).length
  const totalSets = exercises?.filter((_, i) => selected[i]).reduce((acc, ex) => acc + ex.sets.length, 0) || 0

  return (
    <div className="sheet-overlay" onClick={onClose}>
      <div className="sheet" onClick={e => e.stopPropagation()}>
        <div className="sheet-handle" />
        <div className="sheet-header">
          <div className="sheet-title">Log Today's Session</div>
          {exercises && <div className="sheet-steps">{selectedCount} of {exercises.length} exercises</div>}
        </div>

        {!exercises ? (
          <div className="sheet-body">
            <p className="sheet-hint">
              In Ladder web, open today's journal → select all the content → paste below. Works with any workout type.
            </p>
            <textarea
              className="sheet-textarea"
              placeholder={'Split Squat Right\n3/6/26\n30s\nDumbbells ◇\n70%\n8\n40lb\n54lb\n--\n--\n...'}
              value={pastedText}
              onChange={e => { setPastedText(e.target.value); setParseError('') }}
              rows={10}
              autoFocus
            />
            {parseError && <div className="parse-error">{parseError}</div>}
          </div>
        ) : (
          <div className="sheet-body">
            <p className="sheet-hint">Uncheck warmups or movements you don't want to log.</p>
            <div className="session-preview">
              {exercises.map((ex, i) => (
                <div className={`session-exercise${!selected[i] ? ' session-dim' : ''}`} key={i}>
                  <div className="session-ex-header">
                    <input
                      type="checkbox"
                      className="session-checkbox"
                      checked={!!selected[i]}
                      onChange={e => setSelected(p => ({ ...p, [i]: e.target.checked }))}
                    />
                    <div className="session-ex-name">{ex.name}</div>
                    <select
                      className="muscle-select"
                      value={muscleOverrides[ex.name] || ex.muscleGroup}
                      onChange={e => setMuscleOverrides(p => ({ ...p, [ex.name]: e.target.value }))}
                      disabled={!selected[i]}
                    >
                      {muscleOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                  </div>
                  {selected[i] && (
                    <div className="session-sets">
                      {ex.sets.map((s, si) => (
                        <div className="detail-set-row" key={si}>
                          <span className="set-num">Set {si + 1}</span>
                          <span className="set-reps">{s.reps != null ? `${s.reps} reps` : 'AMRAP'}</span>
                          <span className="set-weight">{s.weight ? `${s.weight}lb` : 'BW'}</span>
                          {s.effort && <span className="set-effort">{s.effort}%</span>}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="sheet-footer">
          {exercises && <button className="btn-secondary" onClick={() => setExercises(null)}>Redo</button>}
          {!exercises ? (
            <button className="btn-primary" onClick={handleParse} disabled={!pastedText.trim()}>
              Parse Session
            </button>
          ) : (
            <button className="btn-primary" onClick={handleConfirm} disabled={selectedCount === 0}>
              Log {totalSets} Sets
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════
// SCREENSHOT IMPORT SHEET
// ═══════════════════════════════════════════════════════════════

function ScreenshotImportSheet({ onClose, onImport, apiKey, onSaveApiKey }) {
  const [localApiKey, setLocalApiKey] = useState(apiKey || '')
  const [imageFile, setImageFile] = useState(null)
  const [imageBase64, setImageBase64] = useState(null)
  const [imageMime, setImageMime] = useState('image/jpeg')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [exercises, setExercises] = useState(null)
  const [muscleOverrides, setMuscleOverrides] = useState({})

  const handleFile = (file) => {
    if (!file || !file.type.startsWith('image/')) return
    setImageFile(file)
    setImageMime(file.type)
    const reader = new FileReader()
    reader.onload = (e) => {
      setImageBase64(e.target.result.split(',')[1])
    }
    reader.readAsDataURL(file)
  }

  const analyze = async () => {
    if (!imageBase64) { setError('Please upload a screenshot first.'); return }
    const key = localApiKey.trim()
    if (!key) { setError('Please enter your Anthropic API key.'); return }
    setLoading(true)
    setError('')
    try {
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'x-api-key': key,
          'anthropic-version': '2023-06-01',
          'anthropic-dangerous-direct-browser-access': 'true',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: 'claude-opus-4-6',
          max_tokens: 2048,
          messages: [{
            role: 'user',
            content: [
              { type: 'image', source: { type: 'base64', media_type: imageMime, data: imageBase64 } },
              { type: 'text', text: SCREENSHOT_PROMPT },
            ],
          }],
        }),
      })
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}))
        throw new Error(errData?.error?.message || `API error ${res.status}`)
      }
      const data = await res.json()
      const text = (data.content?.[0]?.text || '').trim()
      let parsed
      try {
        parsed = JSON.parse(text)
      } catch {
        const match = text.match(/```(?:json)?\n?([\s\S]*?)\n?```/)
        if (match) parsed = JSON.parse(match[1])
        else throw new Error('Could not parse response — try again')
      }
      if (!Array.isArray(parsed) || parsed.length === 0) {
        throw new Error('No exercises found in the screenshot')
      }
      if (key !== apiKey) onSaveApiKey(key)
      setExercises(parsed.map(ex => ({ ...ex, muscleGroup: detectMuscleGroup(ex.name) })))
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }

  const handleConfirm = () => {
    onImport(exercises.map(ex => ({
      ...ex,
      muscleGroup: muscleOverrides[ex.name] || ex.muscleGroup,
    })))
    onClose()
  }

  const muscleOptions = Object.entries(MUSCLE_META).map(([k, v]) => ({ value: k, label: v.label }))
  const totalSets = exercises?.reduce((acc, ex) => acc + ex.sets.length, 0) || 0

  return (
    <div className="sheet-overlay" onClick={onClose}>
      <div className="sheet" onClick={e => e.stopPropagation()}>
        <div className="sheet-handle" />
        <div className="sheet-header">
          <div className="sheet-title">Log Today's Workout</div>
          {exercises && <div className="sheet-steps">{exercises.length} exercises · {totalSets} sets</div>}
        </div>

        {!exercises ? (
          <div className="sheet-body">
            <div className="api-key-section">
              <label className="api-key-label">Anthropic API Key</label>
              <input
                className="sheet-input"
                type="password"
                placeholder="sk-ant-..."
                value={localApiKey}
                onChange={e => setLocalApiKey(e.target.value)}
              />
            </div>
            <div
              className={`upload-zone${imageFile ? ' has-image' : ''}`}
              onDrop={e => { e.preventDefault(); handleFile(e.dataTransfer.files[0]) }}
              onDragOver={e => e.preventDefault()}
              onClick={() => document.getElementById('screenshot-input').click()}
            >
              {imageFile ? (
                <div className="upload-preview">
                  <img src={URL.createObjectURL(imageFile)} alt="Screenshot" className="upload-img" />
                  <div className="upload-filename">{imageFile.name}</div>
                </div>
              ) : (
                <>
                  <div className="upload-icon">📷</div>
                  <div className="upload-text">Tap to upload Ladder screenshot</div>
                  <div className="upload-sub">or drag and drop</div>
                </>
              )}
            </div>
            <input
              id="screenshot-input"
              type="file"
              accept="image/*"
              style={{ display: 'none' }}
              onChange={e => handleFile(e.target.files[0])}
            />
            {error && <div className="parse-error">{error}</div>}
          </div>
        ) : (
          <div className="sheet-body">
            <p className="sheet-hint">
              Adjust muscle groups if needed, then confirm.
            </p>
            <div className="session-preview">
              {exercises.map((ex, i) => (
                <div className="session-exercise" key={i}>
                  <div className="session-ex-header">
                    <div className="session-ex-name">{ex.name}</div>
                    <select
                      className="muscle-select"
                      value={muscleOverrides[ex.name] || ex.muscleGroup}
                      onChange={e => setMuscleOverrides(p => ({ ...p, [ex.name]: e.target.value }))}
                    >
                      {muscleOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                  </div>
                  <div className="session-sets">
                    {ex.sets.map((s, si) => (
                      <div className="detail-set-row" key={si}>
                        <span className="set-num">Set {si + 1}</span>
                        <span className="set-reps">{s.reps} reps</span>
                        <span className="set-weight">{s.weight ? `${s.weight}lb` : 'BW'}</span>
                        {s.effort && <span className="set-effort">{s.effort}%</span>}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="sheet-footer">
          {exercises && <button className="btn-secondary" onClick={() => setExercises(null)}>Redo</button>}
          {!exercises ? (
            <button
              className={`btn-primary${loading ? ' btn-loading' : ''}`}
              onClick={analyze}
              disabled={loading || !imageBase64}
            >
              {loading ? 'Analyzing…' : 'Analyze Screenshot'}
            </button>
          ) : (
            <button className="btn-primary" onClick={handleConfirm}>
              Import {totalSets} Sets
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════
// IMPORT SHEET
// ═══════════════════════════════════════════════════════════════

function ImportSheet({ onClose, onImport }) {
  const [step, setStep] = useState(1)
  const [exerciseName, setExerciseName] = useState('')
  const [muscleGroup, setMuscleGroup] = useState('back')
  const [suggestions, setSuggestions] = useState([])
  const [pastedText, setPastedText] = useState('')
  const [parsedSets, setParsedSets] = useState([])
  const [parseError, setParseError] = useState('')

  const handleNameChange = (val) => {
    setExerciseName(val)
    const lower = val.toLowerCase()
    setSuggestions(val.length > 1
      ? KNOWN_EXERCISES.filter(e => e.toLowerCase().includes(lower)).slice(0, 4)
      : [])
    setMuscleGroup(detectMuscleGroup(val))
  }

  const pickSuggestion = (s) => {
    setExerciseName(s)
    setMuscleGroup(detectMuscleGroup(s))
    setSuggestions([])
  }

  const handleNext = () => {
    if (step === 1) {
      if (!exerciseName.trim()) return
      setSuggestions([])
      setStep(2)
    } else if (step === 2) {
      const sets = parseLadderPaste(pastedText)
      if (sets.length === 0) {
        setParseError('No sets found. Ensure you copied the full table rows from Ladder (not just the header).')
        return
      }
      setParsedSets(sets)
      setParseError('')
      setStep(3)
    } else {
      onImport(exerciseName.trim(), muscleGroup, parsedSets)
      onClose()
    }
  }

  const muscleOptions = Object.entries(MUSCLE_META).map(([k, v]) => ({ value: k, label: v.label }))
  const effortColor = (e) => e >= 85 ? 'var(--red)' : e >= 75 ? 'var(--yellow)' : 'var(--text-secondary)'

  return (
    <div className="sheet-overlay" onClick={onClose}>
      <div className="sheet" onClick={e => e.stopPropagation()}>
        <div className="sheet-handle" />
        <div className="sheet-header">
          <div className="sheet-title">Import from Ladder</div>
          <div className="sheet-steps">Step {step} of 3</div>
        </div>

        {step === 1 && (
          <div className="sheet-body">
            <p className="sheet-hint">Which exercise are you importing?</p>
            <div className="input-wrap">
              <input
                className="sheet-input"
                placeholder="e.g. Eccentric Romanian Deadlift"
                value={exerciseName}
                onChange={e => handleNameChange(e.target.value)}
                autoFocus
              />
              {suggestions.length > 0 && (
                <div className="suggestions">
                  {suggestions.map(s => (
                    <button key={s} className="suggestion-item" onClick={() => pickSuggestion(s)}>{s}</button>
                  ))}
                </div>
              )}
            </div>
            {exerciseName.length > 1 && (
              <div className="muscle-select-row">
                <span className="muscle-detected">
                  Mapped to <strong>{MUSCLE_META[muscleGroup]?.label}</strong>
                </span>
                <select
                  className="muscle-select"
                  value={muscleGroup}
                  onChange={e => setMuscleGroup(e.target.value)}
                >
                  {muscleOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              </div>
            )}
          </div>
        )}

        {step === 2 && (
          <div className="sheet-body">
            <p className="sheet-hint">
              In Ladder, open <strong>{exerciseName}</strong> → scroll to the history table → select all rows → paste below.
            </p>
            <textarea
              className="sheet-textarea"
              placeholder={'Date\tTime\tEquipment\tEffort\tReps\tWeight (lb)\t1RM Est.\n3/5/26\t35s\tDumbbells\t80%\t6\t45lb\t54lb'}
              value={pastedText}
              onChange={e => { setPastedText(e.target.value); setParseError('') }}
              rows={9}
            />
            {parseError && <div className="parse-error">{parseError}</div>}
          </div>
        )}

        {step === 3 && (
          <div className="sheet-body">
            <p className="sheet-hint">
              Found <strong>{parsedSets.length} sets</strong> of {exerciseName}. Ready to import?
            </p>
            <div className="parsed-preview">
              {parsedSets.slice(0, 8).map((s, i) => (
                <div className="parsed-row" key={i}>
                  <span className="parsed-date">{s.date}</span>
                  <span className="parsed-reps">{s.reps} reps</span>
                  <span className="parsed-weight">{s.weight ? `${s.weight}lb` : 'BW'}</span>
                  <span className="parsed-effort" style={{ color: effortColor(s.effort) }}>
                    {s.effort ? `${s.effort}%` : '—'}
                  </span>
                </div>
              ))}
              {parsedSets.length > 8 && (
                <div className="parsed-more">+{parsedSets.length - 8} more sets</div>
              )}
            </div>
          </div>
        )}

        <div className="sheet-footer">
          {step > 1 && <button className="btn-secondary" onClick={() => setStep(step - 1)}>Back</button>}
          <button className="btn-primary" onClick={handleNext} disabled={step === 1 && !exerciseName.trim()}>
            {step === 3 ? `Import ${parsedSets.length} Sets` : 'Continue'}
          </button>
        </div>
      </div>
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════
// TODAY VIEW
// ═══════════════════════════════════════════════════════════════

function TodayView({ state, dispatch }) {
  const raw = state.nutrition[TODAY] || {}
  const today = {
    calories: raw.calories ?? 0,
    protein:  raw.protein  ?? 0,
    carbs:    raw.carbs    ?? 0,
    fat:      raw.fat      ?? 0,
    water:    raw.water    ?? 0,
  }
  const { goals } = state

  const [editingStreak, setEditingStreak] = useState(false)
  const [streakInput, setStreakInput] = useState('')

  const setsByMuscle = getWeeklySetsByMuscle(state.workouts)
  const totalWeeklySets = Object.values(setsByMuscle).reduce((a, b) => a + b, 0)
  const lastWorkout = state.workouts[0]

  const dateStr = new Date(TODAY).toLocaleDateString('en-US', {
    weekday: 'long', month: 'long', day: 'numeric',
  })

  const macros = [
    { name: 'Protein', val: today.protein, goal: goals.protein, color: '#22c55e' },
    { name: 'Carbs',   val: today.carbs,   goal: goals.carbs,   color: '#3b82f6' },
    { name: 'Fat',     val: today.fat,      goal: goals.fat,     color: '#f97316' },
  ]

  const commitStreak = () => {
    const v = parseInt(streakInput)
    if (!isNaN(v) && v >= 0) dispatch({ type: 'SET_STREAK', streak: v })
    setEditingStreak(false)
  }

  return (
    <div className="view">
      <div className="header">
        <div>
          <div className="header-date">{dateStr}</div>
          <div className="header-greeting">{getGreeting()}, Dan</div>
        </div>
        <div className="streak-pill">🔥 {state.streak}w</div>
      </div>

      {/* Streak + Weekly Volume */}
      <div className="hero-row">
        <div
          className="hero-card hero-card-accent"
          onClick={() => { if (!editingStreak) { setStreakInput(String(state.streak)); setEditingStreak(true) } }}
        >
          <div className="hero-label">Streak</div>
          {editingStreak ? (
            <input
              className="streak-edit-input"
              type="number"
              value={streakInput}
              onChange={e => setStreakInput(e.target.value)}
              onBlur={commitStreak}
              onKeyDown={e => { if (e.key === 'Enter') commitStreak(); if (e.key === 'Escape') setEditingStreak(false) }}
              autoFocus
              onClick={e => e.stopPropagation()}
            />
          ) : (
            <div className="hero-value" style={{ color: 'var(--green)' }}>{state.streak}</div>
          )}
          <div className="hero-sub">{editingStreak ? 'Enter to save' : 'weeks · tap to edit'}</div>
        </div>
        <div className="hero-card">
          <div className="hero-label">This Week</div>
          <div className="hero-value">{totalWeeklySets}</div>
          <div className="hero-sub">total sets</div>
        </div>
      </div>

      {/* Macro Target */}
      <div className="section-label">Nutrition</div>
      <div className="card">
        <div className="macro-ring-layout">
          <div className="ring-wrap">
            <ActivityRing size={128} strokeWidth={11} progress={today.calories / goals.calories} />
            <div className="ring-center">
              <div className="ring-center-value">{today.calories.toLocaleString()}</div>
              <div className="ring-center-label">of {goals.calories.toLocaleString()} kcal</div>
            </div>
          </div>
          <div className="macro-list">
            {macros.map(m => (
              <div className="macro-item" key={m.name}>
                <div className="macro-item-header">
                  <span className="macro-item-name">{m.name}</span>
                  <span className="macro-item-val">{m.val}g</span>
                </div>
                <ProgressBar progress={m.val / m.goal} color={m.color} height={5} />
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Water */}
      <div className="section-label">Hydration</div>
      <div className="card">
        <div className="water-header">
          <div>
            <div className="water-title">Water Today</div>
            <div className="water-sub">{today.water * 32}oz / {goals.water * 32}oz</div>
          </div>
          <div
            className="water-pct"
            style={{ color: today.water >= goals.water ? 'var(--green)' : 'var(--text-secondary)' }}
          >
            {Math.round((today.water / goals.water) * 100)}%
          </div>
        </div>
        <WaterTracker
          count={today.water}
          goal={goals.water}
          onChange={v => dispatch({ type: 'UPDATE_NUTRITION', date: TODAY, updates: { water: v } })}
        />
      </div>

      {/* Last Session */}
      {lastWorkout && (
        <>
          <div className="section-label">Last Session</div>
          <div className="card">
            <div className="last-workout-header">
              <div>
                <div className="last-workout-date">
                  {new Date(lastWorkout.date).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })}
                </div>
                <div className="last-workout-count">
                  {lastWorkout.exercises.length} exercises · {lastWorkout.exercises.reduce((a, e) => a + e.sets.length, 0)} sets
                </div>
              </div>
              <div className="last-workout-tag">🏋️</div>
            </div>
            {lastWorkout.exercises.map((ex, i) => (
              <div className="last-ex-row" key={i}>
                <span className="last-ex-dot" style={{ background: MUSCLE_META[ex.muscleGroup]?.color || '#666' }} />
                <span className="last-ex-name">{ex.name}</span>
                <span className="last-ex-sets">{ex.sets.length} sets</span>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════
// TRAINING VIEW
// ═══════════════════════════════════════════════════════════════

function TrainingView({ state, dispatch }) {
  const [importOpen, setImportOpen] = useState(false)
  const [sessionOpen, setSessionOpen] = useState(false)
  const [expanded, setExpanded] = useState(null)

  const effortColor = (e) => e >= 85 ? 'var(--red)' : e >= 75 ? 'var(--yellow)' : 'var(--text-secondary)'

  const hasWorkoutToday = state.workouts.some(w => w.date === TODAY)
  const weekStart = getWeekStart()
  const workoutDaysThisWeek = new Set(
    state.workouts.filter(w => w.date >= weekStart).map(w => w.date)
  )
  // Week is complete on the 3rd unique workout day — bump streak when adding today completes that
  const completesWeek = !hasWorkoutToday && workoutDaysThisWeek.size === 2

  return (
    <div className="view">
      <div className="header">
        <div>
          <div className="header-date">Week of Mar 2</div>
          <div className="header-greeting">Muscle Balance</div>
        </div>
        <div className="import-actions">
          <button className="import-btn import-btn-primary" onClick={() => setSessionOpen(true)}>
            + Log Session
          </button>
          <button className="import-btn" onClick={() => setImportOpen(true)}>
            ↓ History
          </button>
        </div>
      </div>

      {/* Muscle Balance */}
      <div className="card">
        <MuscleBalance workouts={state.workouts} />
      </div>

      {/* Workout History */}
      <div className="section-label">History</div>
      {state.workouts.map(workout => (
        <div
          key={workout.id}
          className="card"
          style={{ cursor: 'pointer' }}
          onClick={() => setExpanded(expanded === workout.id ? null : workout.id)}
        >
          <div className="workout-history-header">
            <div>
              <div className="workout-history-date">
                {new Date(workout.date).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })}
              </div>
              <div className="workout-history-meta">
                {workout.exercises.length} exercises · {workout.exercises.reduce((a, e) => a + e.sets.length, 0)} sets
              </div>
            </div>
            <div className="chevron" style={{ transform: expanded === workout.id ? 'rotate(180deg)' : 'none' }}>▾</div>
          </div>
          {expanded === workout.id && (
            <div className="workout-detail">
              {workout.exercises.map((ex, i) => (
                <div className="detail-exercise" key={i}>
                  <div className="detail-ex-header">
                    <span className="detail-ex-dot" style={{ background: MUSCLE_META[ex.muscleGroup]?.color || '#666' }} />
                    <span className="detail-ex-name">{ex.name}</span>
                    <span className="detail-ex-group">{MUSCLE_META[ex.muscleGroup]?.label}</span>
                  </div>
                  <div className="detail-sets">
                    {ex.sets.map((set, si) => (
                      <div className="detail-set-row" key={si}>
                        <span className="set-num">Set {si + 1}</span>
                        <span className="set-reps">{set.reps} reps</span>
                        <span className="set-weight">{set.weight ? `${set.weight}lb` : 'BW'}</span>
                        {set.effort && (
                          <span className="set-effort" style={{ color: effortColor(set.effort) }}>
                            {set.effort}%
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ))}

      {importOpen && (
        <ImportSheet
          onClose={() => setImportOpen(false)}
          onImport={(name, group, sets) => {
            dispatch({ type: 'IMPORT_SETS', exerciseName: name, muscleGroup: group, sets })
          }}
        />
      )}
      {sessionOpen && (
        <SessionImportSheet
          onClose={() => setSessionOpen(false)}
          onImport={exercises => {
            dispatch({ type: 'IMPORT_SESSION', date: TODAY, exercises, bumpStreak: completesWeek })
          }}
        />
      )}
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════
// NUTRITION VIEW
// ═══════════════════════════════════════════════════════════════

function NutritionView({ state, dispatch }) {
  const raw = state.nutrition[TODAY] || {}
  const today = {
    calories: raw.calories ?? 0,
    protein:  raw.protein  ?? 0,
    carbs:    raw.carbs    ?? 0,
    fat:      raw.fat      ?? 0,
    water:    raw.water    ?? 0,
  }
  const { goals } = state
  const [form, setForm] = useState({ calories: '', protein: '', carbs: '', fat: '' })
  const [editing, setEditing] = useState(false)

  const handleLog = () => {
    const updates = {}
    if (form.calories) updates.calories = today.calories + Number(form.calories)
    if (form.protein)  updates.protein  = today.protein  + Number(form.protein)
    if (form.carbs)    updates.carbs    = today.carbs    + Number(form.carbs)
    if (form.fat)      updates.fat      = today.fat      + Number(form.fat)
    dispatch({ type: 'UPDATE_NUTRITION', date: TODAY, updates })
    setForm({ calories: '', protein: '', carbs: '', fat: '' })
    setEditing(false)
  }

  const macroFields = [
    { key: 'protein', label: 'Protein', unit: 'g',    color: '#22c55e', val: today.protein, goal: goals.protein },
    { key: 'carbs',   label: 'Carbs',   unit: 'g',    color: '#3b82f6', val: today.carbs,   goal: goals.carbs },
    { key: 'fat',     label: 'Fat',     unit: 'g',    color: '#f97316', val: today.fat,      goal: goals.fat },
  ]

  return (
    <div className="view">
      <div className="header">
        <div>
          <div className="header-date">Thursday, March 5</div>
          <div className="header-greeting">Nutrition</div>
        </div>
      </div>

      {/* Big calorie ring */}
      <div className="card" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 24, padding: '28px 20px' }}>
        <div className="ring-wrap">
          <ActivityRing size={160} strokeWidth={14} progress={today.calories / goals.calories} />
          <div className="ring-center">
            <div style={{ fontSize: 36, fontWeight: 900, letterSpacing: '-0.04em', color: 'var(--text)', lineHeight: 1 }}>
              {today.calories.toLocaleString()}
            </div>
            <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 5 }}>
              of {goals.calories.toLocaleString()} kcal
            </div>
            <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--green)', marginTop: 6 }}>
              {Math.round((today.calories / goals.calories) * 100)}%
            </div>
          </div>
        </div>

        <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 14 }}>
          {macroFields.map(m => (
            <div key={m.key}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 7 }}>
                <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.07em' }}>
                  {m.label}
                </span>
                <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--text)' }}>
                  {m.val}g <span style={{ color: 'var(--text-secondary)', fontWeight: 400 }}>/ {m.goal}g</span>
                </span>
              </div>
              <ProgressBar progress={m.val / m.goal} color={m.color} height={7} />
            </div>
          ))}
        </div>
      </div>

      {/* Water */}
      <div className="section-label">Hydration</div>
      <div className="card">
        <div className="water-header">
          <div>
            <div className="water-title">Water</div>
            <div className="water-sub">{today.water * 32}oz / {goals.water * 32}oz</div>
          </div>
          <div className="water-pct" style={{ color: today.water >= goals.water ? 'var(--green)' : 'var(--text-secondary)' }}>
            {Math.round((today.water / goals.water) * 100)}%
          </div>
        </div>
        <WaterTracker
          count={today.water}
          goal={goals.water}
          onChange={v => dispatch({ type: 'UPDATE_NUTRITION', date: TODAY, updates: { water: v } })}
        />
      </div>

      {/* Quick Log */}
      <div className="section-label">Quick Log</div>
      <div className="card">
        {!editing ? (
          <button className="log-trigger" onClick={() => setEditing(true)}>+ Add Food / Macros</button>
        ) : (
          <div className="log-form">
            {[
              { key: 'calories', label: 'Calories', unit: 'kcal', color: 'var(--green)' },
              { key: 'protein',  label: 'Protein',  unit: 'g',    color: '#22c55e' },
              { key: 'carbs',    label: 'Carbs',    unit: 'g',    color: '#3b82f6' },
              { key: 'fat',      label: 'Fat',      unit: 'g',    color: '#f97316' },
            ].map(f => (
              <div className="log-field" key={f.key}>
                <label className="log-label" style={{ color: f.color }}>{f.label}</label>
                <div className="log-input-wrap">
                  <input
                    type="number"
                    className="log-input"
                    placeholder="0"
                    value={form[f.key]}
                    onChange={e => setForm(p => ({ ...p, [f.key]: e.target.value }))}
                  />
                  <span className="log-unit">{f.unit}</span>
                </div>
              </div>
            ))}
            <div style={{ display: 'flex', gap: 10, marginTop: 4 }}>
              <button className="btn-secondary" onClick={() => setEditing(false)}>Cancel</button>
              <button className="btn-primary" onClick={handleLog}>Add</button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════
// PROGRESS VIEW
// ═══════════════════════════════════════════════════════════════

function DarkTooltip({ active, payload, valueLabel = '' }) {
  if (!active || !payload?.length) return null
  return (
    <div style={{
      background: 'var(--surface-2)', border: '1px solid var(--border)',
      borderRadius: 10, padding: '9px 13px', fontSize: 13,
    }}>
      <div style={{ color: 'var(--text)', fontWeight: 700 }}>{payload[0].value}{valueLabel}</div>
      <div style={{ color: 'var(--text-secondary)', marginTop: 2 }}>{payload[0].payload.date || payload[0].payload.week}</div>
    </div>
  )
}

function ProgressView({ state }) {
  const weeklyVolume = getWeeklyVolumeHistory(state.workouts)
  const weekStart = getWeekStart()
  const prs = getAllPRs(state.workouts)

  const weightData = state.bodyWeight.slice(-30).map(d => ({
    date: new Date(d.date).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
    weight: d.weight,
  }))

  const weights = weightData.map(d => d.weight)
  const minW = weights.length ? Math.floor(Math.min(...weights)) - 1 : 0
  const maxW = weights.length ? Math.ceil(Math.max(...weights)) + 1 : 100

  const current = state.bodyWeight.at(-1)?.weight ?? null
  const first = state.bodyWeight[0]?.weight ?? null
  const delta = current != null && first != null ? (current - first).toFixed(1) : null
  const deltaPositive = delta > 0

  return (
    <div className="view">
      <div className="header">
        <div>
          <div className="header-date">All Time</div>
          <div className="header-greeting">Progress</div>
        </div>
      </div>

      {/* Weight Trend */}
      <div className="section-label">Body Weight</div>
      <div className="card">
        <div className="chart-header">
          <div className="chart-current">{current ?? '—'} <span>lbs</span></div>
          {delta != null && (
            <div className="chart-delta" style={{ color: deltaPositive ? 'var(--red)' : 'var(--green)' }}>
              {deltaPositive ? '↑' : '↓'} {Math.abs(delta)} lbs
            </div>
          )}
        </div>
        <ResponsiveContainer width="100%" height={160}>
          <LineChart data={weightData} margin={{ top: 4, right: 4, left: -28, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--border-subtle)" vertical={false} />
            <XAxis dataKey="date" tick={{ fill: '#52525b', fontSize: 10 }} interval={6} tickLine={false} axisLine={false} />
            <YAxis domain={[minW, maxW]} tick={{ fill: '#52525b', fontSize: 10 }} tickLine={false} axisLine={false} />
            <Tooltip content={<DarkTooltip valueLabel=" lbs" />} />
            <Line type="monotone" dataKey="weight" stroke="#22c55e" strokeWidth={2} dot={false} activeDot={{ r: 4, fill: '#22c55e' }} />
          </LineChart>
        </ResponsiveContainer>
      </div>

      {/* Weekly Volume */}
      <div className="section-label">Weekly Volume</div>
      <div className="card">
        <div className="chart-header">
          <div className="chart-current">
            {weeklyVolume.at(-1)?.sets ?? 0} <span>sets this week</span>
          </div>
        </div>
        <ResponsiveContainer width="100%" height={140}>
          <BarChart data={weeklyVolume} margin={{ top: 4, right: 4, left: -28, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--border-subtle)" vertical={false} />
            <XAxis dataKey="week" tick={{ fill: '#52525b', fontSize: 10 }} tickLine={false} axisLine={false} />
            <YAxis tick={{ fill: '#52525b', fontSize: 10 }} tickLine={false} axisLine={false} />
            <Tooltip content={<DarkTooltip valueLabel=" sets" />} />
            <Bar dataKey="sets" radius={[5, 5, 0, 0]}>
              {weeklyVolume.map((entry, i) => (
                <Cell key={i} fill={entry.key >= weekStart ? '#22c55e' : '#3f3f46'} />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>

      {/* Personal Records */}
      <div className="section-label">Personal Records</div>
      <div className="card">
        {prs.map((pr, i) => (
          <div className="pr-row" key={i}>
            <div className="pr-dot" style={{ background: MUSCLE_META[pr.muscleGroup]?.color || '#666' }} />
            <div className="pr-info">
              <div className="pr-name">{pr.name}</div>
              <div className="pr-meta">
                {MUSCLE_META[pr.muscleGroup]?.label} · {new Date(pr.date).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
              </div>
            </div>
            <div className="pr-weight">{pr.weight}lb</div>
          </div>
        ))}
      </div>
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════
// BOTTOM NAV
// ═══════════════════════════════════════════════════════════════

const TABS = [
  { key: 'today',     label: 'Today',    Icon: HomeIcon },
  { key: 'training',  label: 'Train',    Icon: DumbbellIcon },
  { key: 'nutrition', label: 'Nutrition', Icon: LeafIcon },
  { key: 'progress',  label: 'Progress', Icon: ChartIcon },
]

function BottomNav({ active, onSwitch }) {
  return (
    <nav className="bottom-nav">
      {TABS.map(({ key, label, Icon }) => (
        <button
          key={key}
          className={`nav-tab${active === key ? ' active' : ''}`}
          onClick={() => onSwitch(key)}
        >
          <Icon />
          <span>{label}</span>
        </button>
      ))}
    </nav>
  )
}

// ═══════════════════════════════════════════════════════════════
// APP ROOT
// ═══════════════════════════════════════════════════════════════

export default function App() {
  const [state, dispatch] = useReducer(reducer, null, loadState)
  const [view, setView] = useState('today')

  // On mount: sync from Supabase. UI shows localStorage instantly; remote data updates it.
  useEffect(() => {
    supabase.from('user_data').select('state').eq('id', 'dan').single()
      .then(({ data, error }) => {
        if (data?.state) {
          // Remote has data — hydrate
          dispatch({ type: 'LOAD_REMOTE', state: data.state })
        } else if (!error || error.code === 'PGRST116') {
          // Remote empty — migrate localStorage up to Supabase
          const local = loadState()
          if (local.workouts.length || Object.keys(local.nutrition).length) {
            supabase.from('user_data').upsert({ id: 'dan', state: local, updated_at: new Date().toISOString() })
          }
        }
      })
      .catch(e => console.error('Supabase load:', e))
  }, [])

  const views = {
    today:     <TodayView     state={state} dispatch={dispatch} />,
    training:  <TrainingView  state={state} dispatch={dispatch} />,
    nutrition: <NutritionView state={state} dispatch={dispatch} />,
    progress:  <ProgressView  state={state} />,
  }

  return (
    <div className="app">
      <div className="view-container">
        {views[view]}
      </div>
      <BottomNav active={view} onSwitch={setView} />
    </div>
  )
}
