import { STORAGE_KEYS, loadFromStorage, saveToStorage } from './storage';
import { toLocalDateStr } from '@/lib/utils';
import type { ExchangeRateCache } from '@/types';

const API_BASE = 'https://open.er-api.com/v6';
const LATEST_TTL = 3600_000; // 1 hour
const HISTORICAL_TTL = 86400_000; // 1 day

const initialCache: ExchangeRateCache = {
  latest: {},
  latestTimestamp: 0,
  historical: {},
  historicalTimestamp: 0,
  historicalPair: '',
};

const loaded=loadFromStorage(STORAGE_KEYS.EXCHANGE_RATES,initialCache);
const cache:ExchangeRateCache=loaded?.latest&&loaded?.historical?loaded:initialCache;
const valid=(value:unknown):value is number=>typeof value==='number'&&Number.isFinite(value)&&value>0;
const updated:Record<string,number>={};


function saveCache() {
  saveToStorage(STORAGE_KEYS.EXCHANGE_RATES, cache);
}

export async function fetchLatestRate(from: string, to: string): Promise<number> {
  if (from === to) return 1;

  const key = `${from}_${to}`;
  const reverseKey = `${to}_${from}`;
  
  if (cache.latest[key] && Date.now() - (updated[key]??0) < LATEST_TTL) {
    return getLatestCachedRate(from,to);
  }

  try {
    const res = await fetch(`${API_BASE}/latest/${from}`);
    if (!res.ok) throw new Error('API error');
    const data = await res.json();
    
    if (data.result !== 'success') throw new Error('API returned error');
    
    const rates = data.rates;
    const rate = rates[to];
    
    if (!valid(rate)) throw new Error('Currency not found');
    
    if (!cache.latest[key]) cache.latest[key] = {};
    cache.latest[key][to] = rate;
    
    if (!cache.latest[reverseKey]) cache.latest[reverseKey] = {};
    cache.latest[reverseKey][from] = 1 / rate;
    
    for (const [currency, currencyRate] of Object.entries(rates)) {
      if (!valid(currencyRate))continue;
      updated[from+'_'+currency]=updated[currency+'_'+from]=Date.now();
      if (!cache.latest[`${from}_${currency}`]) cache.latest[`${from}_${currency}`] = {};
      cache.latest[`${from}_${currency}`][currency] = currencyRate as number;
      
      if (currency !== from) {
        const revKey = `${currency}_${from}`;
        if (!cache.latest[revKey]) cache.latest[revKey] = {};
        cache.latest[revKey][from] = 1 / (currencyRate as number);
      }
    }
    
    cache.latestTimestamp = Date.now();
    saveCache();
    return rate;
  } catch {
    return getLatestCachedRate(from, to);
  }
}

export async function fetchHistoricalRates(from: string, to: string, days: number = 365): Promise<void> {
  if (from === to) return;
  
  const pairKey = `${from}_${to}`;
  
  const dates = Object.keys(cache.historical).sort();
  const relevantDates = dates.filter(d => {
    const rate = cache.historical[d]?.[from]?.[to];
    return rate !== undefined;
  });
  const cachedDaysForPair = relevantDates.length;
  
  const isStale = Date.now() - cache.historicalTimestamp >= HISTORICAL_TTL;
  const needsMoreData = cachedDaysForPair < days * 0.55;
  
  if (!isStale && !needsMoreData && cache.historicalPair === pairKey) {
    return;
  }

  try {
    const start=new Date();start.setDate(start.getDate()-days);
    const params=new URLSearchParams({from:toLocalDateStr(start),base:from,quotes:to});
    const res=await fetch('https://api.frankfurter.dev/v2/rates?'+params);
    if(!res.ok)throw new Error('History unavailable');
    const data=await res.json();
    if(!Array.isArray(data))return;
    let count=0;
    for(const item of data){
      if(!item||item.base!==from||item.quote!==to||!valid(item.rate)||!/^\d{4}-\d\d-\d\d$/.test(item.date))continue;
      const day=cache.historical[item.date]??={};
      (day[from]??={})[to]=item.rate;
      (day[to]??={})[from]=1/item.rate;
      count++;
    }
    if(!count)return;
    cache.historicalPair = pairKey;
    cache.historicalTimestamp = Date.now();
    saveCache();
  } catch (e) {
    console.warn('Failed to fetch historical rates:', e);
  }
}

export function getHistoricalRate(from: string, to: string, date: string): number {
  if (from === to) return 1;
  
  const rate = cache.historical[date]?.[from]?.[to];
  if (valid(rate)) return rate;
  
  const d = new Date(date+'T12:00:00');
  for (let i = 1; i <= 5; i++) {
    d.setDate(d.getDate() - 1);
    const fallbackDate = toLocalDateStr(d);
    const fallbackRate = cache.historical[fallbackDate]?.[from]?.[to];
    if (valid(fallbackRate)) return fallbackRate;
  }
  
  return getLatestCachedRate(from, to);
}

export function getLatestCachedRate(from: string, to: string): number {
  if (from === to) return 1;
  
  const direct=cache.latest[from+'_'+to]?.[to];
  if(valid(direct))return direct;
  for(const pivot of new Set(['EUR','USD',...Object.keys(cache.latest).map(key=>key.split('_')[0])])){
    const src=cache.latest[from+'_'+pivot]?.[pivot];
    const dst=cache.latest[to+'_'+pivot]?.[pivot];
    if(valid(src)&&valid(dst))return src/dst;
    const a=cache.latest[pivot+'_'+from]?.[from], b=cache.latest[pivot+'_'+to]?.[to];
    if(valid(a)&&valid(b))return b/a;
  }
  return NaN; // A missing quote must not be treated as parity.
}

export function getCachedHistoricalDates(): string[] {
  return Object.keys(cache.historical).sort();
}

export function getHistoricalRateForChart(from: string, to: string, date: string): number | null {
  const directRate = cache.historical[date]?.[from]?.[to];
  if (valid(directRate)) return directRate;
  
  const fromRate = cache.historical[date]?.['EUR']?.[from];
  const toRate = cache.historical[date]?.['EUR']?.[to];
  if (valid(fromRate) && valid(toRate)) {
    return toRate / fromRate;
  }
  
  return null;
}
