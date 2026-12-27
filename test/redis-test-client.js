import { createConnection } from 'node:net';

// Dedicated CI Redis service, database 15, never configured from production URL.
export function redisTestCommand(parts) {
  const port = Number(process.env.REDIS_TEST_PORT);
  if (!Number.isInteger(port) || port < 1) throw Error('test_redis_not_configured');
  const database = Number(process.env.REDIS_TEST_DB ?? 15);
  if (!Number.isInteger(database) || database < 0 || database > 15) throw Error('test_redis_database_invalid');
  const encode = args => '*' + args.length + '\r\n' + args.map(x=>{
    const s=String(x);return '$'+Buffer.byteLength(s)+'\r\n'+s+'\r\n';
  }).join('');
  function parse(b, at=0) {
    const end=b.indexOf('\r\n',at);if(end<0)return null;
    const kind=String.fromCharCode(b[at]), raw=b.toString('utf8',at+1,end), start=end+2;
    if(kind==='+'||kind===':'||kind==='-') return {value:kind===':'?Number(raw):raw,end:start,error:kind==='-'};
    const n=Number(raw);if(n===-1)return {value:null,end:start};
    if(kind==='$')return b.length<start+n+2?null:{value:b.toString('utf8',start,start+n),end:start+n+2};
    if(kind==='*'){const value=[];let offset=start;for(let i=0;i<n;i++){const item=parse(b,offset);if(!item)return null;value.push(item.value);offset=item.end;}return {value,end:offset};}
    throw Error('unexpected_resp');
  }
  return new Promise((resolve,reject)=>{
    const socket=createConnection({host:'127.0.0.1',port});let buffer=Buffer.alloc(0), selected=false;
    socket.setTimeout(5000,()=>socket.destroy(Error('redis_test_timeout')));
    socket.on('error',reject);
    socket.on('connect',()=>socket.write(encode(['SELECT',database])+encode(parts)));
    socket.on('data',chunk=>{
      buffer=Buffer.concat([buffer,chunk]);
      for(;;){let result;try{result=parse(buffer);}catch(e){socket.destroy();reject(e);return;}if(!result)return;
        buffer=buffer.subarray(result.end);
        if(result.error){socket.destroy();reject(Error(result.value));return;}
        if(!selected){selected=true;continue;}socket.end();resolve(result.value);return;
      }
    });
  });
}
