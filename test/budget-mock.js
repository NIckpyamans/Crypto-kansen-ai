// Transport stub for older source/compression tests only. Budget correctness is
// tested against a real Redis service in storage-budget.test.js, never here.
export function budgetMock(parts, db) {
  if(parts[0]!=='EVAL'||!parts[1].includes('-- storage-budget-v1'))return null;
  const script=parts[1],n=parts[2],keys=parts.slice(3,3+n-1),args=parts.slice(3+n);
  let value=true;
  if(script.includes("redis.call('MGET'"))value=keys.map(k=>db.get(k)||false);
  else if(script.includes("local prior = redis.call('GET'"))value=db.get(keys[0])||false;
  else if(script.includes("redis.call('SET',KEYS[1]")){
    value=script.includes("'NX'")&&db.has(keys[0])?false:true;
    if(value)db.set(keys[0],'1');
  }
  return {result:JSON.stringify({value,budget:{day:'test',lane:'sources',bytes:100,commands:4}})};
}
