// Run against a built preview with POKERBOOK_TEST_URL and NEXT_PUBLIC_SUPABASE_URL.
// All non-preview traffic is intercepted. No hosted profile is read or written.
import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { findBrowser } from "./harness.mjs";

test("mobile club creation, invites, schedule, leaderboard and launch", async () => {
  const origin = new URL(process.env.POKERBOOK_TEST_URL).origin;
  const backend = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL);
  const browser = await chromium.launch({ executablePath: findBrowser() });
  try {
    const context = await browser.newContext({
      viewport: { width: 360, height: 800 },
      storageState: {
        cookies: [],
        origins: [
          {
            origin,
            localStorage: [
              {
                name: "sb-" + backend.hostname.split(".")[0] + "-auth-token",
                value: JSON.stringify({
                  access_token: "fixture",
                  refresh_token: "fixture",
                  expires_at: Math.floor(Date.now() / 1000) + 3600,
                  user: { id: "fixture" },
                }),
              },
            ],
          },
        ],
      },
    });
    const club={name:"River",id:"fixture",accepted:true,owner:"sam"}
    const info={members:[{handle:"sam",wins:1,games:1},{handle:"bob",wins:0,games:1}],pending:[],series:[],games:[]}
    let created=false
    let launch
    await context.route("**/*",async route=>{
      const req=route.request()
      const url=new URL(req.url())
      if(url.origin===origin)return route.continue()
      if(url.origin!==backend.origin)return route.abort()
      const send=json=>route.fulfill({json})
      switch(url.pathname.split("/").pop()){
        case "pb_clubs_home":return send({handle:"sam",clubs:created?[club]:[],friends:["amy"]})
        case "pb_club_details":return send(info)
        case "pb_club_action":{
          const {p_action,p_data}=req.postDataJSON()
          if(p_action==="create")created=true
          if(p_action==="invite")info.pending.push(p_data.handle)
          if(p_action==="schedule")info.series.push({...p_data,id:"weekly",due:p_data.starts})
          return send(club.id)
        }
        case "pb_start_club_game": launch=req.postDataJSON();return send({id:"table"})
        default:return send([])
      }
    })
    const page=await context.newPage()
    page.setDefaultTimeout(5000)
    const click=name=>page.getByRole("button",{name,exact:true}).click()
    await page.goto(origin+"/clubs")
    await click("Create club →")
    await page.getByLabel("Club name").fill("River")
    await click("Create club")
    await click("Members")
    await click("Invite")
    await page.getByText("@amy · Pending").waitFor()
    await click("Leaderboard")
    await page.getByText("1. @sam").waitFor()
    await click("Games")
    await click("+ Schedule")
    await page.getByLabel("Game name").fill("Friday")
    await page.locator("[name=starts]").fill("2030-05-10T20:00")
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    await click("Save schedule")
    await click("Start")
    await page.getByLabel("4-digit host PIN").fill("1234")
    await page.getByLabel("@bob").check()
    await click("Open table")
    await page.waitForURL("**/session/table")
    assert.deepEqual(launch.p_players,["@sam","@bob"])
    assert.equal(launch.p_series,"weekly")
    assert.equal(launch.p_due,"2030-05-10T20:00+05:30")
  }finally{await browser.close()}
})
