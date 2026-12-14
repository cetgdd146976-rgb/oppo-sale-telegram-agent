const REPO = process.env.GITHUB_REPO || 'cetgdd146976-rgb/oppo-sale-telegram-agent';

const WORKFLOWS = {
  'so-ban': { file: 'daily-agent.yml', inputs: { mode: 'evening', skip_telegram: 'true' } },
  'bao-cao-tong': { file: 'summary-agent.yml', inputs: { skip_telegram: 'true' } },
  'danh-gia-shop': { file: 'shop-eval-agent.yml', inputs: { mode: 'evening', skip_telegram: 'true' } },
  'ton-kho': { file: 'inventory-agent.yml', inputs: { skip_telegram: 'true' } },
  'tiktok': { file: 'tiktok-agent.yml', inputs: { skip_telegram: 'true' } },
};

function jsonRes(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

async function fetchJsonFromGitHub(token, key) {
  const res = await fetch(
    `https://api.github.com/repos/${REPO}/contents/public/data/${key}.json?ref=main&t=${Date.now()}`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github.raw+json',
      },
    }
  );
  if (!res.ok) return null;
  return await res.json();
}

async function fetchWorkflowStatus(token, file) {
  const res = await fetch(
    `https://api.github.com/repos/${REPO}/actions/workflows/${file}/runs?per_page=1`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
      },
    }
  );
  if (!res.ok) return 'idle';
  const j = await res.json();
  const run = j.workflow_runs?.[0];
  if (!run) return 'idle';
  if (run.status === 'in_progress' || run.status === 'queued') return 'running';
  return run.conclusion === 'success' ? 'ok' : 'fail';
}

async function dispatchWorkflow(token, key) {
  const wf = WORKFLOWS[key];
  if (!wf) return { key, ok: false, error: 'Unknown agent' };
  const res = await fetch(
    `https://api.github.com/repos/${REPO}/actions/workflows/${wf.file}/dispatches`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ref: 'main', inputs: wf.inputs }),
    }
  );
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    return { key, ok: false, status: res.status, error: errText.slice(0, 120) };
  }
  return { key, ok: true };
}

export default async (req) => {
  const token = (process.env.GITHUB_TOKEN || '').trim();
  if (!token) {
    return jsonRes({ ok: false, configured: false, error: 'Chua cau hinh GITHUB_TOKEN tren Netlify' }, 503);
  }

  const url = new URL(req.url);

  if (req.method === 'GET') {
    const action = url.searchParams.get('action') || 'status';
    if (action === 'data') {
      const entries = await Promise.all(
        Object.keys(WORKFLOWS).map(async (k) => [k, await fetchJsonFromGitHub(token, k).catch(() => null)])
      );
      return jsonRes({ ok: true, configured: true, data: Object.fromEntries(entries) });
    }
    const statuses = await Promise.all(
      Object.entries(WORKFLOWS).map(async ([k, wf]) => [k, await fetchWorkflowStatus(token, wf.file).catch(() => 'idle')])
    );
    return jsonRes({ ok: true, configured: true, statuses: Object.fromEntries(statuses) });
  }

  if (req.method === 'POST') {
    let body = {};
    try {
      body = await req.json();
    } catch {}
    const target = body.agent || 'all';
    const keys = target === 'all' ? Object.keys(WORKFLOWS) : [target];
    const results = await Promise.all(keys.map((k) => dispatchWorkflow(token, k)));
    const allOk = results.every((r) => r.ok);
    return jsonRes({ ok: allOk, results }, allOk ? 200 : 500);
  }

  return jsonRes({ ok: false, error: 'Method not allowed' }, 405);
};

export const config = {
  path: '/api/dashboard',
};
