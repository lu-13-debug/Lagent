// 可交互浏览器本地联调站点：只监听 127.0.0.1，提供搜索、表单提交、分页三类页面。
// 用法：node scripts/browser-site-fixture.mjs 会打印地址并保持运行，Ctrl+C 结束。
import http from 'node:http';
import { pathToFileURL } from 'node:url';

const escapeHtml = value => String(value || '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[char]);

const page = (title, body) => `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head><body>${body}</body></html>`;

function readBody(request) {
  return new Promise(resolve => {
    let body = '';
    request.on('data', chunk => { body += chunk; if (body.length > 10000) request.destroy(); });
    request.on('end', () => resolve(body));
    request.on('error', () => resolve(body));
  });
}

export function startFixtureSite() {
  const requests = [];
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url || '/', 'http://127.0.0.1');
    const body = request.method === 'POST' ? await readBody(request) : '';
    requests.push({ method: request.method, path: `${url.pathname}${url.search}`, body });
    const send = (html, status = 200) => {
      response.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      response.end(html);
    };
    if (url.pathname === '/search') {
      send(page('搜索', '<h1>搜索</h1><form method="get" action="/results"><input id="q" name="q"><button id="search-btn" type="submit">搜索</button></form>'));
      return;
    }
    if (url.pathname === '/results') {
      const q = url.searchParams.get('q') || '';
      send(page('结果', `<h1>结果：${escapeHtml(q)}</h1><ul><li id="result-1">ITEM-ALPHA</li><li id="result-2">ITEM-BETA</li></ul>`));
      return;
    }
    if (url.pathname === '/form') {
      send(page('表单', '<h1>联系人表单</h1><form method="post" action="/submitted"><input id="name" name="name"><input id="email" name="email"><button id="submit" type="submit">提交</button></form>'));
      return;
    }
    if (url.pathname === '/submitted' && request.method === 'POST') {
      const params = new URLSearchParams(body);
      send(page('已提交', `<h1>提交成功：${escapeHtml(params.get('name') || '')}</h1><p>${escapeHtml(params.get('email') || '')}</p>`));
      return;
    }
    if (url.pathname === '/list') {
      const current = Math.max(1, Math.min(3, Number(url.searchParams.get('page')) || 1));
      const items = [current * 2 - 1, current * 2].map(index => `<li id="item-${index}">ITEM-${index}</li>`).join('');
      const next = current < 3 ? `<a id="next" href="/list?page=${current + 1}">下一页</a>` : '<p id="end">PAGE-3-END</p>';
      send(page(`第 ${current} 页`, `<h1>LIST-PAGE-${current}</h1><ul>${items}</ul>${next}`));
      return;
    }
    send(page('未找到', '<h1>404</h1>'), 404);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({
        url: `http://127.0.0.1:${address.port}`,
        requests,
        close: () => new Promise(done => server.close(() => done()))
      });
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const site = await startFixtureSite();
  console.log(`fixture: ${site.url}`);
}
