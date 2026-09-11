export default function handler(req,res) {
  res.setHeader('Cache-Control','no-store');
  return res.status(200).json({mode:'preparation',liveTrading:false,monitoring:false,notifications:false,requestedLiveBudget:5,ledger:null,blockers:['Bitvavo handelsverbinding ontbreekt','Blijvende handelsopslag ontbreekt','Worker en orderbewaking ontbreken','Notificaties ontbreken']});
}
