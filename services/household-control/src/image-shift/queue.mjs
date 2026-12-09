import {createHash} from 'node:crypto';
import {closeSync,mkdirSync,openSync} from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import schema from './schema.json' with {type:'json'};

export class ImageQueue {
  constructor(directory) {
    mkdirSync(directory,{recursive:true,mode:0o700});
    const file=path.join(directory,'requests.sqlite');
    closeSync(openSync(file,'a',0o600));
    this.db=new DatabaseSync(file);
    try {
      this.db.exec("PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; BEGIN IMMEDIATE");
      this.db.exec(schema.join('\n'));
      const columns=this.db.prepare("PRAGMA table_info(image_requests)").all();
      if(!columns.some(row=>row.name==='options'))this.db.exec("ALTER TABLE image_requests ADD COLUMN options TEXT");
      this.db.exec("COMMIT");
    } catch(error) { this.db.close(); throw error; }
  }
  saveRecipe(chat,settings) {
    const encoded=JSON.stringify(settings);
    const id=createHash('sha256').update(JSON.stringify([chat,encoded])).digest('hex');
    this.db.prepare('INSERT OR IGNORE INTO image_recipes(id,chat,settings) VALUES(?,?,?)').run(id,chat,encoded);
    return id;
  }
  recipe(chat,id) {
    const row=this.db.prepare('SELECT settings FROM image_recipes WHERE chat=? AND id=?').get(chat,id);
    if(!row)throw Error('Render recipe was not found in this conversation.');
    return JSON.parse(row.settings);
  }
  receipt(chat,id) {
    const row=id ? this.db.prepare('SELECT id,receipt FROM image_render_receipts WHERE chat=? AND id=?').get(chat,id) :
      this.db.prepare('SELECT id,receipt FROM image_render_receipts WHERE chat=? ORDER BY completed DESC,rowid DESC LIMIT 1').get(chat);
    if(!row)throw Error('No completed render receipt found in this conversation.');
    return {jobId:row.id,...JSON.parse(row.receipt)};
  }
  catalog(node,search) {
    if(node) {
      const row=this.db.prepare('SELECT definition FROM image_node_catalog WHERE name=?').get(node);
      if(!row)throw Error('Node is absent from the installed catalog: '+node);
      return JSON.parse(row.definition);
    }
    const rows=this.db.prepare('SELECT name FROM image_node_catalog ORDER BY name').all();
    return {ready:rows.length>0,nodes:rows.map(r=>r.name).filter(n=>n.toLowerCase().includes((search??'').toLowerCase()))};
  }
  outputs(id) {
    return this.db.prepare('SELECT bytes FROM image_extra_outputs WHERE job=? ORDER BY ordinal').all(id).map(r=>r.bytes);
  }
  reserve({chat,speaker,source,invocation,reference,options}) {
    const id=createHash('sha256').update(JSON.stringify([chat,speaker,source,invocation])).digest('hex');
    const now=Date.now();
    const stored=options&&typeof options==='object'&&Object.keys(options).length?JSON.stringify(options):null;
    this.db.prepare("INSERT OR IGNORE INTO image_requests(id,chat,speaker,state,created,updated,reference,options) VALUES(?,?,?,'reserved',?,?,?,?)").run(id,chat,speaker,now,now,reference??null,stored);
    return id;
  }
  queue(id,prompt,reference,deferred=false) {
    if(!/^[a-f0-9]{64}$/.test(id) || typeof prompt!=='string' || !prompt.trim() || prompt.length>32768 ||
        (reference && (!Buffer.isBuffer(reference) || reference.length>25*1024*1024))) throw Error('Invalid local image request');
    const now=Date.now();
    this.db.prepare("UPDATE image_requests SET state=?,prompt=?,reference=COALESCE(reference,?),updated=?,heartbeat=? WHERE id=? AND state='reserved'").run(deferred?'pending':'approved',prompt,reference??null,now,now,id);
    if(!this.db.prepare("SELECT 1 FROM image_requests WHERE id=? AND prompt=?").get(id,prompt)) throw Error('Unbound local generation');
  }
  forChat(chat,speaker) {
    return this.db.prepare("SELECT id,state,cancel FROM image_requests WHERE chat=? AND speaker=? AND state IN ('pending','approved','rendering','restoring') ORDER BY created").all(chat,speaker);
  }
  control(chat,speaker,id,action) {
    const condition=action==='start' ? "state='approved' WHERE state='pending'" :
      action==='stop' ? "cancel=1, state=CASE WHEN state IN ('reserved','pending','approved') THEN 'cancelled' ELSE state END WHERE state IN ('reserved','pending','approved','rendering','restoring')" : null;
    if(!condition) throw Error('Unknown image action');
    this.db.prepare("UPDATE image_requests SET updated=?, "+condition+" AND chat=? AND speaker=? AND id=?").run(Date.now(),chat,speaker,id);
    return this.forChat(chat,speaker);
  }
  observe(id) {
    const tick=Date.now();
    this.db.prepare("UPDATE image_requests SET heartbeat=? WHERE id=? AND (heartbeat IS NULL OR heartbeat<?)").run(tick,id,tick-4000);
    return this.db.prepare("SELECT state,error,CASE WHEN state='complete' THEN output END AS output FROM image_requests WHERE id=?").get(id);
  }
  abandon(id) {
    this.db.prepare("UPDATE image_requests SET cancel=1, state=CASE WHEN state IN ('reserved','pending','approved') THEN 'cancelled' ELSE state END WHERE id=?").run(id);
  }
  close() {this.db.close();}
}
