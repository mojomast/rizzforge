import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';

// Inputs contain synthetic session credentials. Never print them, browser URLs,
// request bodies, or exception text. All browsers are local and disposable.
let stage='initialization';
try {
  const {humanOrigin,humanCookie,ownerOrigin,ownerCookie}=JSON.parse(await readFile(process.argv[2],'utf8'));
  const {chromium}=await import(pathToFileURL(process.env.CONTRIBUTOR_PLAYWRIGHT));
  const browser=await chromium.launch({executablePath:process.env.CONTRIBUTOR_CHROMIUM,headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
  try {
    async function open(origin,value){
      const context=await browser.newContext();
      await context.addCookies([{name:'rizzforge_session',value,url:origin,httpOnly:true,sameSite:'Strict'}]);
      const page=await context.newPage();
      const response=await page.goto(`${origin}/#chat`);
      assert.equal(response.status(),200);
      await page.locator('#rf-chat-compose').waitFor({timeout:15000});
      return page;
    }
    stage='owner page'; const owner=await open(ownerOrigin,ownerCookie);
    stage='human page'; const human=await open(humanOrigin,humanCookie);
    if (process.argv[3] === 'recovered') {
      stage='recovered post';
      await human.locator('#rf-chat-compose').fill('Synthetic recovered browser post');
      await human.getByRole('button',{name:'Post to team'}).click();
      stage='owner receives recovered post';
      await owner.getByText('Synthetic recovered browser post',{exact:true}).waitFor({timeout:15000});
    } else {
    stage='post';
    await human.locator('#rf-chat-compose').fill('Synthetic companion message');
    await human.getByRole('button',{name:'Post to team'}).click();
    stage='owner receives post'; await owner.getByText('Synthetic companion message',{exact:true}).waitFor({timeout:15000});
    stage='answer';
    await human.locator('#rf-chat-answer').fill('Synthetic companion answer');
    await human.getByRole('button',{name:'Submit answer'}).click();
    stage='owner receives answer'; await owner.getByText('Synthetic companion answer',{exact:true}).first().waitFor({timeout:15000});
    }
  } finally { await browser.close(); }
} catch { console.error(`synthetic browser journey failed at ${stage}; details suppressed`); process.exitCode=1; }
