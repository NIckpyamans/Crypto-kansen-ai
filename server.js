import http from 'node:http';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import desk from './api/desk.js';
import { preflightHandler } from './lib/preflight-endpoint.js';
import market from './api/market.js';
import signal from './api/signal.js';
import {initialLedger} from './lib/paper.js';
import {requireOwner} from './lib/security.js';
const db=new DatabaseSync(process.env.PAPER_DB || 'paper.sqlite');
db.exec('CREATE TABLE IF NOT EXISTS ledger (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL)');
db.prepare('INSERT OR IGNORE INTO ledger VALUES (1, ?)').run(JSON.stringify(initialLedger()));
const files={'/':'index.html','/app.js':'app.js','/desk.js':'desk.js','/shadow-ui.js':'shadow-ui.js','/bots-ui.js':'bots-ui.js','/styles.css':'styles.css'};
http.createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  if(req.method!=='GET'){res.writeHead(405);return res.end('Read-only preparation');}
  if(!requireOwner(req,res)) return;
  const path=new URL(req.url,'http://localhost').pathname;
  if(path==='/api/status'){
    res.setHeader('Content-Type','application/json');
    return res.end(JSON.stringify({mode:'paper-preparation',liveTrading:false,monitoring:false,notifications:false,ledger:JSON.parse(db.prepare('SELECT value FROM ledger WHERE id=1').get().value)}));
  }
  if(path==='/api/signal'){
    res.status=code=>{res.statusCode=code;return res};
    res.json=data=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(data));};
    return signal(req,res);
  }
  if(path==='/api/strategy'){
    res.setHeader('Content-Type','application/json');
    try{return res.end(readFileSync(new URL('./research/strategy-report.json',import.meta.url)));}
    catch{return res.end(JSON.stringify({version:1,status:'Nog geen strategie-run beschikbaar. Draai npm run research.'}));}
  }
  if(path==='/api/desk'){
    res.status=code=>{res.statusCode=code;return res};
    res.json=data=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(data));};
    return desk(req,res);
  }
  if(path==='/api/preflight'){
    res.status=code=>{res.statusCode=code;return res};
    res.json=data=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(data));};
    return preflightHandler(req,res);
  }
  if(path==='/api/market'){
    res.status=code=>{res.statusCode=code;return res};
    res.json=data=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(data));};
    return market(req,res);
  }
  if(!files[path]){res.writeHead(404);return res.end('Not found');}
  res.setHeader('Content-Type',path.endsWith('.js')?'text/javascript':path.endsWith('.css')?'text/css':'text/html');
  res.end(readFileSync(new URL('./public/'+files[path],import.meta.url)));
}).listen(Number(process.env.PORT || 3000),process.env.HOST||'127.0.0.1',()=>console.log('Crypto dashboard: http://'+(process.env.HOST||'127.0.0.1')+':'+(process.env.PORT||3000)));
