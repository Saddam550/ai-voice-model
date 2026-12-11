// Compare server quote.php against the store's own calculateTotals() logic (copied verbatim from index.html)
const fs=require('fs');
const src=fs.readFileSync('./products.js','utf8').replace('const PRODUCTS','globalThis.PRODUCTS'); eval(src);
const html=fs.readFileSync('../backup/aura_store_original.html','utf8');
const m=html.match(/function calculateTotals\(\) \{[\s\S]*?\n    \}\n/); eval(m[0].replace('function calculateTotals','globalThis.calculateTotals=function'));
const cases=[
 {cart:[{id:7,qty:1}],promo:null,d:'standard'},
 {cart:[{id:3,qty:1}],promo:'SAVE10',d:'standard'},
 {cart:[{id:2,qty:2},{id:9,qty:1}],promo:'AURA15',d:'express'},
 {cart:[{id:11,qty:3}],promo:'BOGUS',d:'standard'},
 {cart:[{id:1,qty:1},{id:4,qty:2},{id:8,qty:1}],promo:'SAVE10',d:'express'},
];
(async()=>{let pass=0;
for(const c of cases){ globalThis.state={cart:c.cart,promoCode:c.promo,deliverySpeed:c.d}; const t=calculateTotals();
 const r=await (await fetch('http://127.0.0.1:8090/api/quote.php',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({items:c.cart.map(i=>({...i,price:0.01})),promo:c.promo||'',delivery:c.d})})).json();
 const ok=['subtotal','discount','shipping','tax','total'].every(k=>Math.abs(+t[k].toFixed(2)-r[k])<0.006);
 console.log(ok?'PASS':'FAIL', JSON.stringify(c.cart), c.promo, c.d, 'js total', t.total.toFixed(2), 'server', r.total); if(ok)pass++;}
const bad=await (await fetch('http://127.0.0.1:8090/api/quote.php',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({items:[{id:999,qty:1},{id:7,qty:-5},{id:7,qty:1,price:0}]})})).json();
console.log('tamper test: rejected', bad.rejected_ids, 'total', bad.total, bad.total>0?'PASS (client price ignored)':'FAIL');
console.log(pass+'/'+cases.length+' totals match');})();
