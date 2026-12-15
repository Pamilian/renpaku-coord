// 端末間の同期。変更は更新日時の新しいほうを採用する。
// SyncCore は通信先を知らないので、テストでは偽の通信先を渡せる。
(function (root) {
  const TRIP = '_trip';
  const emptyMeta = () => ({ uid: '', cursor: 0, dirty: {}, tombs: {} });

  // host: { items(), trip(), meta, saveMeta(), apply({ upserts, deletes, trip }), status(state) }
  // remote: { listen(sinceMs, onRecords, onError) => stop, put(rec) => { stale? } }
  class SyncCore {
    constructor(host) { this.h = host; this.remote = null; this.ready = false; }

    start(uid, remote) {
      this.stop();
      const h = this.h;
      this.first = h.meta.uid !== uid;
      if (this.first) {
        h.meta = { ...emptyMeta(), uid };
        h.items().forEach(i => { if (!i.sample) h.meta.dirty[i.id] = 1; });
        if (h.trip().updatedAt) h.meta.dirty[TRIP] = 1;
        h.saveMeta();
      }
      this.remote = remote;
      h.status('syncing');
      // サーバー時刻の前後を考えて、少し前から読み直す
      this.off = remote.listen(Math.max(0, h.meta.cursor - 60000), r => this.receive(r, true), () => h.status('error'));
    }
    stop() { if (this.off) this.off(); this.off = this.remote = null; this.ready = false; clearTimeout(this.timer); }

    // ローカルの変更を記録する。未ログインでも、一度連携した端末では次回送るために残す
    mark(id, deletedAt) {
      const m = this.h.meta;
      if (!m.uid) return;
      m.dirty[id] = 1;
      if (deletedAt) m.tombs[id] = deletedAt; else delete m.tombs[id];
      if (this.ready) { clearTimeout(this.timer); this.timer = setTimeout(() => this.flush(), 1200); }
    }
    localTime(id) {
      if (id === TRIP) return this.h.trip().updatedAt || 0;
      const it = this.h.items().find(i => i.id === id);
      return it ? it.updatedAt || 0 : this.h.meta.tombs[id] || 0;
    }

    receive(recs, live) {
      const h = this.h, m = h.meta, out = { upserts: [], deletes: [], trip: null };
      for (const r of recs) {
        const mine = this.localTime(r.id), force = r.id === TRIP && this.first;
        if (r.updatedAt > mine || force) {
          try {
            if (r.deleted) { if (h.items().some(i => i.id === r.id)) out.deletes.push(r.id); }
            else if (r.id === TRIP) out.trip = JSON.parse(r.json);
            else out.upserts.push(JSON.parse(r.json));
            delete m.dirty[r.id]; delete m.tombs[r.id];
          } catch { /* 壊れた記録は無視する */ }
        } else if (r.updatedAt === mine) delete m.dirty[r.id];
        if (live && r.s > m.cursor) m.cursor = r.s;
      }
      if (live) this.first = false;
      if (out.upserts.length || out.deletes.length || out.trip) h.apply(out);
      h.saveMeta();
      if (live) { this.ready = true; this.flush(); }
    }

    async flush() {
      if (!this.ready) return;
      if (this.busy) { this.again = true; return; }
      this.busy = true;
      const h = this.h, remote = this.remote;
      let failed = 0;
      // 旅行は服を参照するので最後に送る
      const ids = Object.keys(h.meta.dirty).sort((a, b) => (a === TRIP) - (b === TRIP));
      if (ids.length) h.status('syncing');
      for (const id of ids) {
        if (this.remote !== remote) break;
        const rec = this.record(id);
        if (!rec) { delete h.meta.dirty[id]; continue; }
        try {
          const res = await remote.put(rec);
          if (this.remote !== remote) break;
          if (res && res.stale) this.receive([res.stale], false);
          else if (this.localTime(id) === rec.updatedAt) { delete h.meta.dirty[id]; delete h.meta.tombs[id]; }
        } catch { failed++; }
      }
      this.busy = false;
      if (this.remote !== remote) { this.again = false; if (this.ready) this.flush(); return; }
      h.saveMeta();
      if (this.again) { this.again = false; return this.flush(); }
      h.status(failed ? 'error' : 'ok');
      clearTimeout(this.timer);
      if (failed) this.timer = setTimeout(() => this.flush(), 30000);
    }
    record(id) {
      const h = this.h;
      if (id === TRIP) return h.trip().updatedAt ? { id, updatedAt: h.trip().updatedAt, deleted: false, json: JSON.stringify(h.trip()) } : null;
      const it = h.items().find(i => i.id === id);
      if (it) return it.sample ? null : { id, updatedAt: it.updatedAt || 1, deleted: false, json: JSON.stringify(it) };
      const t = h.meta.tombs[id];
      return t ? { id, updatedAt: t, deleted: true, json: '' } : null;
    }
  }

  // Firebase との接続。設定があるときだけ読み込む
  const BASE = 'https://www.gstatic.com/firebasejs/12.0.0/';
  async function connectFirebase(config, onUser) {
    const [A, U, F] = await Promise.all(['firebase-app.js', 'firebase-auth.js', 'firebase-firestore.js'].map(f => import(BASE + f)));
    const app = A.initializeApp(config), auth = U.getAuth(app), db = F.getFirestore(app);
    auth.languageCode = 'ja';
    U.onAuthStateChanged(auth, onUser);
    const rec = d => { const v = d.data(); return { id: d.id, updatedAt: +v.updatedAt || 0, deleted: !!v.deleted, json: String(v.json || ''), s: v.s && v.s.toMillis ? v.s.toMillis() : 0 }; };
    return {
      signIn: () => U.signInWithPopup(auth, new U.GoogleAuthProvider()),
      signOut: () => U.signOut(auth),
      remote(uid) {
        const col = F.collection(db, 'users', uid, 'recs');
        return {
          listen(since, cb, err) {
            let started = false;
            return F.onSnapshot(F.query(col, F.where('s', '>', F.Timestamp.fromMillis(since))), { includeMetadataChanges: true }, snap => {
              if (!started) { if (snap.metadata.fromCache) return; started = true; cb(snap.docs.map(rec)); return; }
              const ch = snap.docChanges().filter(c => c.type !== 'removed').map(c => rec(c.doc));
              if (ch.length) cb(ch);
            }, err);
          },
          put: r => F.runTransaction(db, async t => {
            const ref = F.doc(col, r.id), cur = await t.get(ref);
            if (cur.exists()) {
              const c = rec(cur);
              if (c.updatedAt > r.updatedAt) return { stale: c };
              if (c.updatedAt === r.updatedAt) return {};
            }
            t.set(ref, { updatedAt: r.updatedAt, deleted: r.deleted, json: r.json, s: F.serverTimestamp() });
            return {};
          })
        };
      }
    };
  }

  const api = { SyncCore, emptyMeta, connectFirebase, TRIP };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Sync = api;
})(typeof self !== 'undefined' ? self : this);
