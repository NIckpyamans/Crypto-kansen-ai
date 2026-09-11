// Pure paper-trading state machine. No exchange credentials or order execution.
export const initialLedger = () => ({cash:20, realized:0, wins:0, losses:0, paused:true, pending:null, position:null, events:[]});
const fee = 0.005; // conservative combined fee + execution allowance, each side
export function publish(state, signal, now) {
  const s = structuredClone(state);
  const {symbol, entry, stop, target, allocation, expiresAt, confirmed} = signal;
  if (s.paused || s.pending || s.position) throw Error('Proef gepauzeerd of positie/signaal bestaat');
  if (!['BTC','ETH','SOL','LINK','ADA','AVAX','DOT','LTC','UNI'].includes(symbol)) throw Error('Munt niet toegestaan');
  if (![entry,stop,target,allocation,expiresAt,now].every(Number.isFinite) || !confirmed || !(stop>0 && stop<entry && target>entry && allocation>0 && allocation<=s.cash && expiresAt>now && expiresAt<=now+3600000)) throw Error('Ongeldig signaal');
  const units=allocation/(entry*(1+fee));
  const loss=allocation-units*stop*(1-fee), profit=units*target*(1-fee)-allocation;
  if(loss>(s.cash*.02)+1e-9 || profit<.5 || profit/loss<2) throw Error('Risicolimiet of netto opbrengst onvoldoende');
  s.pending={...signal,units,publishedAt:now};
  s.events.push({type:'published',at:now,signal:s.pending});
  return s;
}
export function observe(state, quote, now) {
  const s=structuredClone(state);
  if(!Number.isFinite(now) || !Number.isFinite(quote.at) || quote.at>now || now-quote.at>60000 || !Number.isFinite(quote.bid) || !Number.isFinite(quote.ask) || quote.bid<=0 || quote.ask<quote.bid) return s;
  const p=s.pending;
  if(p && now>=p.expiresAt){s.pending=null;s.events.push({type:'expired',at:now});}
  else if(p && quote.symbol===p.symbol && quote.at>p.publishedAt){
    if(quote.valid!==true || quote.ask<=p.stop){s.pending=null;s.events.push({type:'invalidated',at:now});}
    else if(!s.paused && quote.ask<=p.entry){s.position={...p,openedAt:now};s.cash-=p.allocation;s.pending=null;s.events.push({type:'opened',at:now,price:p.entry});}
  }
  const pos=s.position;
  if(pos && quote.symbol===pos.symbol && now>pos.openedAt){
    const reason=quote.bid<=pos.stop?'stop':quote.bid>=pos.target?'target':now-pos.openedAt>=72*3600000?'timeout':quote.valid===false?'trend-break':null;
    if(reason){const proceeds=pos.units*quote.bid*(1-fee), net=proceeds-pos.allocation;s.cash+=proceeds;s.realized+=net;if(net>0)s.wins++;else if(net<0)s.losses++;s.events.push({type:'closed',at:now,reason,price:quote.bid,net});s.position=null;}
  }
  return s;
}
