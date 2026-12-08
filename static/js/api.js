window.CLAMS = (() => {
  const $ = (selector) => document.querySelector(selector);

  const esc = (value) =>
    String(value ?? '').replace(/[&<>"']/g, (char) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[char]));

  let csrfToken = '';
  let toastTimer = null;

  function setCsrfToken(token) {
    csrfToken = token || '';
  }

  function getCsrfToken() {
    return csrfToken;
  }

  async function api(path, method = 'GET', body) {
    const headers = {};
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (method !== 'GET') {
      headers['X-CSRF-Token'] = csrfToken;
    }

    const response = await fetch(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });

    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(result.error || `Request failed (${response.status})`);
    }
    return result;
  }

  function toast(message) {
    const node = $('#toast');
    if (!node) return;
    node.textContent = message;
    node.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.classList.remove('show'), 2500);
  }

  function icon(name, className = '') {
    return window.CLAMS_ICON ? window.CLAMS_ICON(name, className) : '';
  }

  // Deterministic self-contained 21x21 matrix tag SVG for asset labels (works offline)
  function qrSvg(text, size = 126) {
    const value = String(text || 'CLAMS');
    const dim = 21;
    const grid = Array.from({ length: dim }, () => Array(dim).fill(false));
    const drawFinder = (r0, c0) => {
      for (let r = 0; r < 7; r++) {
        for (let c = 0; c < 7; c++) {
          const border = r === 0 || r === 6 || c === 0 || c === 6;
          const center = r >= 2 && r <= 4 && c >= 2 && c <= 4;
          grid[r0 + r][c0 + c] = border || center;
        }
      }
    };
    drawFinder(0, 0);
    drawFinder(0, dim - 7);
    drawFinder(dim - 7, 0);

    let seed = 2166136261;
    for (let i = 0; i < value.length; i++) {
      seed ^= value.charCodeAt(i);
      seed = Math.imul(seed, 16777619);
    }

    for (let r = 0; r < dim; r++) {
      for (let c = 0; c < dim; c++) {
        const inFinder = (r < 8 && c < 8) || (r < 8 && c >= dim - 8) || (r >= dim - 8 && c < 8);
        if (inFinder) continue;
        seed ^= (r * 31 + c * 17 + 7);
        seed = Math.imul(seed, 16777619);
        grid[r][c] = ((seed >>> 24) & 1) === 1;
      }
    }

    let rects = '';
    for (let r = 0; r < dim; r++) {
      for (let c = 0; c < dim; c++) {
        if (grid[r][c]) {
          rects += `<rect x="${c}" y="${r}" width="1" height="1"/>`;
        }
      }
    }
    return `<svg width="${size}" height="${size}" viewBox="0 0 ${dim} ${dim}" shape-rendering="crispEdges" role="img" aria-label="Asset tag matrix"><rect width="${dim}" height="${dim}" fill="#fff"/><g fill="#14243a">${rects}</g></svg>`;
  }

  return { $, esc, api, toast, icon, qrSvg, setCsrfToken, getCsrfToken };
})();
