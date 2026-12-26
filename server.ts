import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { runSameSeedComparison } from './src/simulation/comparison.ts';
import { normalizeSeed } from './src/simulation/rng.ts';
import type {
  BenchmarkResult,
  DensityMode,
  PriorityLevel,
} from './src/simulation/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATA_DIR = path.resolve(__dirname, 'data');
const RUNS_FILE = path.join(DATA_DIR, 'runs.json');
const MAX_SAVED_RUNS = 50;

const VALID_DENSITIES = new Set<DensityMode>(['low', 'medium', 'peak']);
const VALID_PRIORITIES = new Set<PriorityLevel>(['critical', 'urgent', 'standard']);
const VALID_BASES = new Set(['base-west', 'base-south']);
const VALID_HOSPITALS = new Set(['hosp-north', 'hosp-east']);

function loadRuns(): BenchmarkResult[] {
  try {
    if (!fs.existsSync(RUNS_FILE)) return [];
    const raw = fs.readFileSync(RUNS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveRuns(runs: BenchmarkResult[]): void {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(RUNS_FILE, JSON.stringify(runs.slice(0, MAX_SAVED_RUNS), null, 2), 'utf8');
  } catch (err) {
    console.error('Failed to persist benchmark runs:', err);
  }
}

let savedRuns: BenchmarkResult[] = loadRuns();

async function createApp() {
  const app = express();
  app.use(express.json({ limit: '256kb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      service: 'FlowChain AI Simulation Backend',
      savedBenchmarks: savedRuns.length,
    });
  });

  app.get('/api/runs', (_req: Request, res: Response) => {
    res.json({ runs: savedRuns });
  });

  app.post('/api/benchmark', (req: Request, res: Response) => {
    const body = req.body ?? {};
    const seed = normalizeSeed(body.seed ?? 42019);
    const density: DensityMode = VALID_DENSITIES.has(body.density)
      ? body.density
      : 'medium';
    const priority: PriorityLevel = VALID_PRIORITIES.has(body.priority)
      ? body.priority
      : 'critical';
    const baseId: string = VALID_BASES.has(body.baseId)
      ? body.baseId
      : 'base-west';
    const hospitalId: string = VALID_HOSPITALS.has(body.hospitalId)
      ? body.hospitalId
      : 'hosp-north';
    const withIncident = Boolean(body.withIncident);

    try {
      const result = runSameSeedComparison({
        seed,
        density,
        baseId,
        hospitalId,
        priority,
        withIncident,
      });
      savedRuns.unshift(result);
      if (savedRuns.length > MAX_SAVED_RUNS) {
        savedRuns = savedRuns.slice(0, MAX_SAVED_RUNS);
      }
      saveRuns(savedRuns);
      res.status(201).json({ result });
    } catch (err) {
      console.error('Benchmark error:', err);
      res.status(500).json({ error: 'Failed to execute same-seed comparison.' });
    }
  });

  app.delete('/api/runs/:id', (req: Request, res: Response) => {
    const id = String(req.params.id ?? '').trim();
    if (!id) {
      res.status(400).json({ error: 'Run ID is required.' });
      return;
    }
    const before = savedRuns.length;
    savedRuns = savedRuns.filter((r) => r.id !== id);
    if (savedRuns.length === before) {
      res.status(404).json({ error: 'Run not found.' });
      return;
    }
    saveRuns(savedRuns);
    res.json({ ok: true, id });
  });

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const port = Number(process.env.PORT) || 3000;
  app.listen(port, '0.0.0.0', () => {
    console.log(`FlowChain AI server listening on http://localhost:${port}`);
  });
}

createApp().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
