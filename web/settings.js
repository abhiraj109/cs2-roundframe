(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const frame = $('preview');
  const scene = $('scene');
  const steam = $('steam-id');
  const save = $('save');
  const refresh = $('refresh');
  let live = false;
  let editing = false;
  let busy = false;
  let timer;
  let revision = 0;

  function status(id, message, state = '') {
    const node = $(id);
    if (node.textContent !== message) node.textContent = message;
    node.dataset.state = state;
  }

  // Keep the iframe viewport identical to OBS. Scale only its presentation in Settings.
  new ResizeObserver(([entry]) => {
    frame.style.transform = `scale(${entry.contentRect.width / 640})`;
  }).observe(frame.parentElement);

  function updatePreview() {
    const source = new URL('/', location.origin);
    if ($('hide-id').checked) source.searchParams.set('hide-id', '1');
    $('url').value = $('open').href = source.href;
    if (!live) source.searchParams.set('demo', '1');
    $('sample').setAttribute('aria-pressed', String(!live));
    $('live').setAttribute('aria-pressed', String(live));
    frame.title = live ? 'Live overlay' : 'Sample overlay';
    if (frame.src !== source.href) frame.src = source.href;
  }
  $('sample').onclick = () => { live = false; updatePreview(); };
  $('live').onclick = () => { live = true; updatePreview(); };
  $('hide-id').onchange = () => {
    updatePreview();
    status('copy-status', 'Paste the new URL in OBS.');
  };
  $('url').onclick = () => $('url').select();
  $('copy').onclick = async () => {
    const value = $('url').value;
    try {
      await navigator.clipboard.writeText(value);
      if (value === $('url').value) status('copy-status', 'Source URL copied', 'ok');
    } catch {
      $('url').select();
      status('copy-status', 'Press Ctrl+C to copy the selected URL.', 'waiting');
    }
  };
  $('expand').hidden = !document.fullscreenEnabled;
  $('expand').onclick = () => scene.requestFullscreen().catch(() => frame.focus());
  $('collapse').onclick = () => document.exitFullscreen();
  document.addEventListener('fullscreenchange', () => {
    $('collapse').hidden = document.fullscreenElement !== scene;
    if (!$('collapse').hidden) $('collapse').focus();
  });
  $('guide').onclick = () => $('help').showModal();
  updatePreview();

  async function getJson(url, body) {
    const options = { cache: 'no-store', signal: AbortSignal.timeout(6000) };
    if (body) {
      options.method = 'POST';
      options.headers = { 'Content-Type': 'application/json' };
      options.body = JSON.stringify(body);
    }
    const response = await fetch(url, options);
    const data = await response.json();
    if (!response.ok) {
      const error = new Error(data.error || `HTTP ${response.status}`);
      error.status = response.status;
      throw error;
    }
    return data;
  }

  function showConnections(settings, { profile, state }) {
    const active = settings.effective_steam_id;
    if (!editing) steam.value = settings.steam_id;
    status('server', 'Server online', 'ok');
    if (active) {
      status('detect-title', settings.using_auto_detect ? 'Account detected' : 'Manual selection', 'ok');
      status('detect-detail', active);
    } else {
      status('detect-title', 'Waiting for Steam', 'waiting');
      status('detect-detail', 'Sign in to Steam or enter your ID below.');
    }

    const offline = profile.status === 'offline';
    const pending = active && (active !== profile.steam_id || ['starting', 'syncing'].includes(profile.status));
    refresh.disabled = !active || pending || offline;
    if (offline) {
      status('profile', 'Disabled');
      status('profile-detail', 'Restart without --offline to enable sync.');
    } else if (!active) {
      status('profile', 'Waiting');
      status('profile-detail', 'Select a Steam account to sync your stats.');
    } else if (pending) {
      status('profile', 'Syncing');
      status('profile-detail', 'Checking your public profile…');
    } else if (profile.status === 'online') {
      status('profile', 'Connected', 'ok');
      const rating = profile.premier_rating?.toLocaleString('en-US') ?? '—';
      const count = profile.last20.match_count;
      const history = profile.history_source === 'local' ? 'Local history' : `${count} match${count === 1 ? '' : 'es'}`;
      status('profile-detail', `Premier Rating ${rating} · ${history}`);
    } else {
      const labels = { cached: 'Cached', partial: 'Limited' };
      status('profile', labels[profile.status] || 'Unavailable', 'waiting');
      status('profile-detail', profile.error || 'Waiting for a public profile.');
    }

    const provider = state.data.provider?.steamid;
    if (state.connected && active && provider && active !== provider) {
      status('gsi', 'Mismatch', 'waiting');
      status('gsi-detail', 'CS2 is using a different Steam account.');
    } else if (state.connected) {
      status('gsi', 'Connected', 'ok');
      status('gsi-detail', state.data.map?.name || 'Receiving data from CS2.');
    } else {
      status('gsi', state.received_at ? 'Disconnected' : 'Waiting');
      status('gsi-detail', 'Join a match to see the live score and K/D/A.');
    }
    steam.disabled = save.disabled = false;
  }

  async function load() {
    const current = ++revision;
    try {
      const [settings, overlay] = await Promise.all([getJson('/api/settings'), getJson('/api/overlay')]);
      if (current === revision) showConnections(settings, overlay);
    } catch {
      if (current !== revision) return;
      status('server', 'Reconnecting', 'waiting');
      status('detect-title', 'Server unavailable', 'error');
      status('detect-detail', 'Check that run_overlay.bat is running.');
      for (const id of ['profile', 'gsi']) {
        status(id, 'Offline');
        status(id + '-detail', 'Waiting for the local server.');
      }
      save.disabled = refresh.disabled = true;
    } finally {
      if (current === revision) timer = setTimeout(load, 5000);
    }
  }

  steam.addEventListener('input', () => {
    editing = true;
    steam.removeAttribute('aria-invalid');
    status('feedback', '');
  });

  async function submit(isSave) {
    if (busy) return;
    busy = true;
    clearTimeout(timer);
    revision++;
    steam.disabled = save.disabled = refresh.disabled = true;
    const feedback = isSave ? 'feedback' : 'sync-status';
    status(feedback, isSave ? 'Saving account…' : 'Requesting sync…');
    try {
      if (isSave) {
        const { settings } = await getJson('/api/settings', { steam_id: steam.value.trim() });
        steam.value = settings.steam_id;
        editing = false;
        status('sync-status', '');
        status(feedback, settings.steam_id ? 'Account saved.' : 'Automatic detection enabled.', 'ok');
      } else {
        await getJson('/api/refresh-profile', {});
        status(feedback, 'Sync requested. Retry limits still apply.', 'ok');
      }
    } catch (error) {
      status(feedback, error.message, 'error');
      if (isSave && error.status === 400) steam.setAttribute('aria-invalid', 'true');
    } finally {
      busy = false;
      steam.disabled = false;
      await load();
      if (isSave && steam.hasAttribute('aria-invalid')) steam.focus();
    }
  }

  $('account-form').onsubmit = (event) => {
    event.preventDefault();
    if (!save.disabled) submit(true);
  };
  refresh.onclick = () => submit(false);
  load();
})();
