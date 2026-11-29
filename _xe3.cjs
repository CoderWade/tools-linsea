const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const fs = require("fs");
// Use the exact production parser.
const src = fs.readFileSync("/app/server/source-proxy.mjs", "utf8");
const body = src.match(/function parseXeRate[\s\S]*?\n}\n/)[0].replace(/^function/, "function");
eval(body);

const CODES = "AED,AFN,ALL,AMD,AOA,ARS,AUD,AWG,AZN,BAM,BBD,BDT,BGN,BHD,BIF,BMD,BND,BOB,BRL,BSD,BTN,BWP,BYN,BZD,CAD,CDF,CHF,CLP,CNY,COP,CRC,CUP,CVE,CZK,DJF,DKK,DOP,DZD,EGP,ETB,EUR,FJD,FKP,GBP,GEL,GHS,GIP,GMD,GNF,GTQ,GYD,HKD,HNL,HTG,HUF,IDR,ILS,INR,IQD,ISK,JMD,JOD,JPY,KES,KGS,KHR,KMF,KRW,KWD,KYD,KZT,LAK,LBP,LKR,LRD,LSL,LYD,MAD,MDL,MGA,MKD,MMK,MNT,MOP,MRU,MUR,MVR,MWK,MXN,MYR,MZN,NAD,NGN,NIO,NOK,NPR,NZD,OMR,PAB,PEN,PGK,PHP,PKR,PLN,PYG,QAR,RON,RSD,RUB,RWF,SAR,SBD,SCR,SDG,SEK,SGD,SHP,SLE,SOS,SRD,SSP,STN,SVC,SYP,SZL,THB,TJS,TMT,TND,TOP,TRY,TTD,TWD,TZS,UAH,UGX,UYU,UZS,VES,VND,VUV,WST,XAF,XCD,XOF,XPF,YER,ZAR,ZMW,ZWL".split(",");

(async () => {
  for (const gap of [200, 600, 2000]) {
    let ok = 0, blocked = 0, miss = [];
    const t0 = Date.now();
    for (const c of CODES) {
      try {
        const r = await fetch(`https://www.xe.com/currencyconverter/convert/?Amount=1&From=USD&To=${c}`, {
          headers: { "User-Agent": UA, Accept: "text/html" }, signal: AbortSignal.timeout(15000),
        });
        if (r.status === 403 || r.status === 429) blocked++;
        const h = await r.text();
        if (parseXeRate(h, c)) ok++; else miss.push(c);
      } catch (e) { miss.push(c); }
      await new Promise(r => setTimeout(r, gap));
    }
    console.log(`间隔 ${String(gap).padEnd(4)}ms  ${ok}/${CODES.length}  被封 ${blocked}  耗时 ${((Date.now()-t0)/1000).toFixed(0)}s`);
    if (miss.length) console.log(`   缺失(${miss.length}): ${miss.slice(0,10).join(",")}`);
    await new Promise(r => setTimeout(r, 4000));
    if (blocked > 0) { console.log("   已被封，停止测试"); break; }
  }
})();
