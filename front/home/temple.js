// The Dojo's Temple on the front page (front/home.html): GoldenEye 007's
// Temple from above, in the Dojo's 3/4 view (web/src/dojo/live/map.ts), with
// four CouchBots, one of each level, replaying a real recorded minute from the
// Dojo on a loop: a dot each, its last five seconds as a fading trail, and a
// cross where it went down. Beside the big map, a running play-by-play and
// each level's kills in this minute.
//
// home/home.js loads this only as a map nears the screen, then calls
// LCTemple.mount(canvas, {feed, legend}). A map draws only while it's on
// screen. With reduce motion on, it draws one moment and stays still.
//
// The minute, made small (from the CouchBot mockups' copy of the recording):
//   v   every number the floor's corners use
//   t   floor triangles: per corner x, z, y as indexes into v, a character each
//   w   open edges, with a wall hanging under: ax, ay, az, bx, by, bz, the same way
//   p   weapon and armour spots: x, z, y in 8-unit steps
//   s   about four samples a second: the time in 20 ms steps, then per CouchBot
//       x, z, y in 8-unit steps (y plus 1000 while it's down)
//   k   kills: [ms, by, on, weapon]; k0 the kills before the minute; l each
//       slot's level; d the minute's length in ms
// Characters are base 64 (A–Z a–z 0–9 - _); two make one number, -2048 to 2047.
(() => {
  const D = {
    v: [
      -3587, -3275, -2963, -2808, -2495, -2340, -2183, -2028, -1871, -1716, -1559, -1404, -1247, -1092, -935, -781,
      -624, -469, -312, -157, 0, 157, 233, 312, 469, 624, 781, 935, 1247, 1404, 1559, 1716, 1871, 2183, 2495, 2652,
      2808, 2963, 3275, 4211, 4679,
    ],
    t: 'eNUgLUeLUeNUgNUgLUePUgNUeNUePUgPUgNUZNYePUeNUZNYZPYePUkPSgNUgPUkPSkNSgNUgTYePUeTYgTYgPUePUeaYgTYeTYeaYgaYgTYiTYhaYiaYiTYhTYhaYgTYhaYhTYgTYgaYhaYhdYifYidYhdYhfYifYiaYhdYidYiaYhaYhdYnfYodYndYnfYofYodYmdYnfYndYmdYmfYnfYkdYmfYmdYkdYkfYmfYidYkfYkdYidYifYkfYcFUbLUcLUcFUbFUbLUeLUeFUcFUeLUcFUcLUgLUeFUeLUgLUgFUeFUbBYZAYZBYbBYbAYZAYcBYbAYbBYcBYcAYbAYeBYcAYcBYeBYeAYcAYcBYbFUcFUcBYbBYbFUeAYkBSkASeAYeBYkBSKBUICUKCUKBUIBUICUKAUIBUKBUKAUIAUIBUOAYKBUOBYOAYKAUKBUQLRKJUKLUQLRQJRKJUSLRQJRQLRSLRSJRQJRQNRSLRQLRQNRSNRSLRECUDLUELUECUDCUDLUILUECUELUILUICUECUKJUICUILUKJUKCUICUKLUKJUILUOPYMNYMPYOPYONYMNYMPYGNUGPUMPYMNYGNUGPUENUEPUGPUGNUENUERUGPUEPUERUGRUGPUDNUEPUENUDNUDPUEPUELUDNUENUELUDLUDNUEYUGRUERUEYUGYUGRUDRUEYUERUDRUDYUEYUGRUIYUIRUGRUGYUIYUEfWGdWEdWEfWGfWGdWGYUEaUGaUGYUEYUEaUGaUEdWGdWGaUEaUEdWQQYOVYQUYQQYOPYOVYQUYZVYXUYQUYOVYZVYXUYZPYXQYXUYZVYZPYOPYXQYZPYOPYQQYXQYZNYOPYZPYZNYONYOPYZHYONYZNYZHYOHYONYZAYOBYZBYZAYOAYOBYZBYOHYZHYZBYOBYOHYZdYOfYZfYZdYOdYOfYZVYOdYZdYZVYOVYOdYMdYKfYMfYMdYKdYKfYOfYMdYMfYOfYOdYMdYGdWKfYKdYGdWGfWKfYcdYbfYcfYcdYbdYbfYbfYZdYZfYbfYbdYZdYcdYefYedYcdYcfYefYefYgdYedYefYgfYgdYedYgaYeaYedYgdYgaYMlUKjUKlUMlUMjUKjUMfYKjUMjUMfYKfYKjUclUbjUblUclUcjUbjUcfYbjUcjUcfYbfYbjUSlUMjUMlUSlUSjUMjUUlUSjUSlUUlUUjUSjUblUUjUUlUblUbjUUjUSjUUfRSfRSjUUjUUfRUdRSfRUfRUdRSdRSfRXURTSRQUROVRXURQUROVRZVRXURQURTSRQQRONRQURQQRONROVRQURXURZNRXQRXURZVRZNRTSRXURXQRQQRTSRXQRQQRZNRSNRQQRXQRZNRQQRSNRQNRONRQQRQNROdRSdROYROVRZYRZVROVROYRZYRSdRZYROYRSdRUdRZYRZdRZYRUdRcdRefRedRcdRcfRefReYRcdRedReYRcYRcdReVRcYReYReVRcVRcYRZVRcYRcVRZVRZYRcYRofSndSnfSofSodSndSmdSkfSmfSmdSkdSkfSnfSmdSmfSnfSndSmdSgdRkfSkdSgdRgfRkfSedRgfRgdRedRefRgfRoPSkNSkPSoPSoNSkNSkVSoPSkPSkVSoVSoPSmYSoVSkVSmYSnYSoVSmYSkdSmdSmYSkVSkdSoYSoVSnYSoYSndYodYoYSnYSndYkNSoHSkHSkNSoNSoHSkHSnFSmFSkHSoHSnFSmBSkHSmFSmBSkBSkHSmASkBSmBSmASkASkBSnBSmASmBSnBSnASmASoBSnASnBSoBSoASnASnFSoBSnBSnFSoHSoBS',
    w: 'eULeUNgUNgULeUNZYNZYPeUPgUPkSPkSNgUNeUPeYTgYTgUPeYTeYaiYaiYTiYThYThYTgYTgYahYahYdhYfhYfiYfiYdiYahYahYdnYfoYfoYfoYdnYdmYdmYfnYfmYdkYdkYfmYfkYdiYdiYfkYfbULcULbUFbULeUFcUFcULeULgULgUFgUFeUFZYBbYBbYAZYAcYAbYAcYBeYBeYAcYAcUFcYBbYBbUFkSAeYAeYBkSBKUCKUBIUBIUCKUAIUAIUAIUBKUBOYBOYAKUAKULQRLQRJKUJSRLSRJSRJQRJQRLQRNSRNSRLEUCDUCDUCDULEULIULIUCEUCKUJKUCIULKULMYPOYPOYNMYNGUPMYPMYNGUNGUNEUNEUPEURGURGUPDUNDUPDUPEUPEUNEULDULDUNEURDURDURDUYDUYEUYIUYIURIURGURGUYIUYEWdEWfEWfGWfGUaGUYEUYEUaGWdGUaEUaEWdQYUQYQOYPOYVXYUQYUXYQXYUZYVZYPQYQXYQZYNZYHOYHOYNZYAOYAZYHZYBOYBOYHOYfZYfZYdZYVOYVOYdMYdKYdMYfOYfOYdMYdKYdGWdGWfKYfcYdbYdZYfbYfbYdZYdeYdcYdcYfeYfeYfgYfgYfgYdeYaeYdgYdgYaKUjKUlKUlMUlMUjMYfKYfKUjbUlcUlcUlcUjcUjcYfbYfbUjMUlSUlSUjMUjSUlUUlUUlbUlbUjUUjSRfSUjUUjURfURfURdSRdSRfORNORVZRVZRNZRNSRNQRNORNORdSRdORYORdORVORYZRdZRYURdZRdcRdcRfcRfeRfeRdeRYcRYcRdeRYeRVeRVcRVcRVZRVZRYcRYnSfoSfoSfoSdoSdnSdkSfmSfmSfnSfnSdmSdkSdgRdgRfkSfgRdeRdeRfgRfoSPoSNkSPkSVoSVoSPmSYnSYmSdmSYkSVkSdoSYoSVoYdoSYnSYnYdkSHkSNoSNoSHnSFmSFmSFmSBkSBkSHmSAkSAmSBnSBnSAmSAoSBoSAoSAnSAnSBnSFoSHoSB',
    p: 'b-gkgBcEfbgDa0gngDedgvg7cCdAgDcwb9gDa1bTgBkngHg-kngpg-kAgBg7cCdAgDcwb9gDiIc1gBiHcRgDivc4gDgkaFg8ejaJg-ejbRg-nxe0faoQcrfcejbRg-fzghfGhDfUfJebfafJopi_fb',
    s: 'AFgtd6g7fid3g7e-eEfFbZeZgAARgsd0g7frdwg7fFd4fFbSePgAAdgxdwg7fqdfg7fGdrfFbHeHgAAog0dwg7fodag7fFdcfFa6d_gAA1hCd4g7fedbg7fCdNfFaydzgABBhGd2g7fYdZg7e5dEfFaxdpgABOhKd2g7fZdRg7eoc8fLazdWgABbhLd6g7fPdIg7eXc8fTa1dIgABohKd4g7e_dHg7eIc8faa3c5gAB1hGd3g7e5dEg7d8c9fha5cugACDhKeCg7e2c7g7dtc_foa9ccgACQhTeLg4exc6g7dfc9fvbAcSgACghaeRg1eYc0g7dOdCf4bFb8gACwhdeOgzeQc6g7c8dGgAbJbxgADBhfeVgyePdBg7cxc1gAbNbtgADVh7eZgkeXdAg7cncmgAbMbrgADnh0eYgoeoc-g7cTcngAbIbigAD5hqeTgte1dAg7b_ckgAbJbogAEJhTeMg4fDc2g7b1cRgAbRb7gAEbhGebg7fTcqg7b0cCgAbKb8gAEtg7eag7ficyg7bqcAgAbDb6gAFCgteTg7fqc1wjbgcKgAbIb1gAFMgeeLg7frc2wjbZcMgAbKb0gAFagTeLg7fsc2wjbccKgAbSb1gAFpf9eMg7fsc3wjbZcNgAbZb3gAF9fxeWg7fsc4wjbPcOgAbgblgAGMfvegg7frc5wjbKb5gAbubngAGefpelg7frc5wjbVb0gAcMbigAGtfXepg7frc4wjbmb7gAchbqgAG9fKepg7frc5wjb4cFgAcxbvgAHNe4eog7frc5wjcHcBgAc4b0gAHdenepg7frc5wjcRb5gAc5b5gAHrebetg7frc5wjcZb-gAc5b8gAH4ebe0g7frc6wjcbb7gAc5b-gAIDecfAg7frc6wjcdb1gAc5b6gAIOedfQg7frc6wjcebxgAc2bygAIdegfhg7frc6wjcebwgAcubjgAIreffzg7frc6wjcfbwgAcobbgAI6eggFg7frc6wjcgbvgAclbagAJJemgNg7frc6wjccbwgAckbagAJbe4gMg7frc6wjcXbqgAcjbbvoJnfHgPg7frc6wjcabjgAcjbbvoJzfWgQg7frc6wjcbbigAcibbvoJ_flgTg7a2fegAccbhgAcibbvoKKfqgXg7a4fggAccbhgAcjbbvoKafqgbg7bFfrgAcdbigAcjbbvoKlflghg7bIf2gAcabogAcibbvoK1fcgrg7bNgCgAcTbrgAcibbvoLFfLgtg7bagDgAcGbtgAcjbbvoLUe6gug7bngCgAb2bugAcjbbvoLjeogvg7b0gGgAbsb4gAcjbbvoLuehgtg7b4gNgAbmb9gAcjbbvoL6edgqg7b8gbgAbeb7gAcjbbvoMGeegog7b9gigAbUb3gAcjbcvoMdenglg7b-gmgAbFb1gAcjbcvoMte4ghg7cAgkgAbBcCgAcjbcvoM9fIgcg7cCgbgAa-cUgAcjbbvoNOfggXg7cDgFgAa9csgAcjbbvoNhfrgQg7cEfygAazdHgAcjbbvoNrfsgNg7cEfkgAavdVgAcjbbvoN-figMg7b_fegAa0dkgAcjbbvoOKfVgLg7b-fggAa1dkgAcjbbvoOVfJgLg7b9flgAa1dkgAcjbbvoOge9gLg7b-fsgAa1dkgAcjbbvoOsexgKg7cBf5gAa0dkgAbuaigAO_eigHg7b9gHgAa0dkgAbwaigAPKeggAg7b4gJgAazdkgAbxaigAPYeffzg7bygEgAa0dkgAbxaigAPqedffg7bkgCgAa7dkgAb2algAP8edfEg7bVf6gAa3dkgAcAazgAQHeee3g7bLf-gAa3dkgAcEa7gAQWegeog7a-f9gAa0dkgAcLbOgAQmereng7a0gJgAa1dkgAcRbggAQxe1eog7azgVgAa1dkgAcVbrgAQ8fAeog7a0gfgAa2dkgAcZb1gARIfLepg7a3gjgAa2dkgAcdcAgARWfheng7a6gkgAaxdYgAcjcWgARmfwejg7a7gegAa1dQgAcmcngAR5f5eUg7a3gJgAa7dGgAcrc-gASKfyeNg7a4f4gAbBdGgAc3dBgASWfkeKg7a9f1gAbIdKgAdOc-f4SlfgeEg7bGf7gAbSdNgAdlc7fsS3fnd7g7bOf5gAbZdJgAd5c7fiTHf0dug7bTftgAbfc6gAeLc7fZTRf5dlg7bVfjgAbhcvgAeac8fSTff3dZg7bZfTgAbicggAerc9fJTtfxdJg7bdfBgAbZcQgAe4dAfFT7fic3g7bbetgAbScAgAfHdOfFUNffcng7bVeXgAbXb2gAfJdhfFUZfjcbg7bMeOgAbWbzgAfIdtfFUkfpcNg7bAeEgAbRbvgAfEd7fFUvftcDg7a4d7gAbJbwgAfAeGfFVCf6bvg7a3djgAa-cAgAexeVfFVMf5bkg7a1dagAa5cIgAeoeXfFVdf2bUg7awdRgAaucZgAeeeafFVpfxbFg7avdIgAalcagAecedfFV3fnayg7a2c9gAaocYgAeaejfFWEffasg7a1dCgAatcWgAecetfFWRfTavg7aqdFgAapcdgAeee5fFWffKa1g7amdEgAascigAedfJfFWue5bCg7alc7gAa0cngAedfbfFW7esbLg7aoc8voazcmgAeeftfFXPejbKg7apc8voaxckgAeegCfFXdejbAg7aoc8voa0cbgAeggIfFXqeiazg7aoc7voa5cRgAeogNfFX3ejakg7aoc7voa-cEgAevgOfFYDejaWg7anc7vobFb3gAe4gNfFYOelaLg7anc7vobNb1gAfFgLfFYaesaIg7amc6vobRb4gAfRgLfFYxfDaHg7amc6vobeb4gAfpgLfFZBfTaHg7amc6vobsbwgAf4gTfFZMfhaHg7amc6vob0bkgAf9gZfFZdf0aGg7amc6vob-bhgAf-gdfFZpgAaGg7amc6vocHbmgAf-gefFZ0gGaCg7amc6vocUbogAf-gffFaBf-Z3g7amc6vocbbvgAf-gffFaQfyZpg7amc6vocdb0gAgDgkfFadf7Zqg7amc6vochbygAgOgnfFaogCZtg7amc6voclbrgAgXgpfFazgLZzg7amc6vocobjgAgkgofFa_gXZ7g7jWbvgAcrbVgAgxgofFbPgkaFg7jWb3gAcobDgAhBgnfFbbglaKg7jWb_gAcra1gAhNgnfFbmgeaRg7jXcOgAcwavgAhbgqfFbxgYaXg7jUcYgAcyawgAhngqfFb7gOadg7jUcjgAc0axgAhxgofFcHgEakg7jVcxgAc0a3gAh-gmfFcSf6arg7jVc9gAcxbAgAiLglfFcdfyaxg7jWdJgAcubKgAiXgmfFcofua3g7jUdWgAcsbWgAikgnfFczfxa9g7jWdigAcpbhgAivgnfFc-f5bBg7jZdwgAclbugAi1gqfFdJf7bGg7jVdzgAcebygAi3gsfFdVf7bQg7jTd0gAcXbwgAi4gyfFdff5bYg7jUd0gAcRbqgAi4g4fFdpf1bjg7jTd0gAcLbigAi2g8fFd0fybug7jTd0gAcEbfgAiyhFfFeAfvb7g7jUd0gAb7bigAishQfFeLfpcEg7jTd0gAb0brgAirhbfFeWfhcQg7jTd0gAbub1gAishofFegffcYg7jTd0gAbob8gAiuhyfFesfjcmg7jTd0gAbhb9gAiyiBfFe3fncug7jTd0gAbYb5gAiyiLfFfCfsc6g7jTd0gAbUbzgAixiWfFfNf2dDg7jTd0gAbUbwgAixilfFfXf9dIg7jTd0gAbWbugAiwixfFfif-dRg7jVd_gAbdbugAiyi6fFftf5dcg7jaeMgAbpbvgAi4jBfFf5f0dpg7jkeSgAbybqgAjEjGfFgEfvdyg7jseRf_b2bkgAjOjIfFgPfkd7g7j3ePf8b8bggAjbjGfFgaffeAg7kBeOf4cCbhgAjljDfFglfgeEg7kMeNf1cKbmgAjxjEfHgxfjeJg7kZeMfwcUbtgAj-jFfJg8freLg7kjeKftcab1gAkIjFfKhHf3eNg7kyeKfochb5gAkWjEfNhSf7eSg7lAeJfkclb4gAkijDfPhjf4eYg7lTeLfdcobtgAk0jAfShufxedg7lgeLfZcpbigAlBjBfUh5fuehg7lseMfZcrbYgAlNjBfWiEfvejg7l3eNfZcrbKgAlYjDfYiUf4ekg7mKePfZcra3gAlqjAfZifgDemg7mXeTfZcrargAl1i6fZiqgOemg7mjeVfZcqaggAl9iyfZi1gXemg7mweXfZcqaWgAmEirfZjBgleog7m_ebfZcqaHgAmKiifZjMgxeog7nLecfZcpZ-gAmLidfZjYg6eqg7nUeifZcqZugAmLiRfZjlg8eyg7nUeofZctZhgAmEiBfZjxg8e9g7nNesfZc7ZWgAl-h0fZj9g7fIg7nGevfZdBZWgDl6hrfZkRg9ffg7nEe2fZdEZXgFl0hYfZkcg8fqg7nIe3fZdFZYgGl0hUfZkog7f4g7nSe3fZdFZYgGl4hLfZk8g4gKg7nme1fZdFZYgGmEg8fZlOgogKg7nye1fZdFZYgGmUgyfZlfgWgKg7n0e1fZdKZZgKmfgkfZlvgDgLg7n_ewfZdUZXgRmkgafZl9fwgMg7oPe0fZdmZWgfmrgKfZmMfqgUg7oOeyfZd2ZVgrmxf-fZmbfigig7oWehfZeDZWg0m0f9fZmtfTglg7oWeRfZeZZRg7mxf4fZm6fDgkg7oceLfZeoZQg7m1fwfZnQengmg7oleHfZe_ZOg7nBfhfZnjebgtg7opd9fZfYZEg7nTfZfZnwengtg7oud8fZfoZLg7ndfVfZn_e4gqg7oxd2fZfyZWg7nkfUfZoOfMgmg7opdzfZf2Zbg7nifRfZocfcgkg7ofdzfZfrZmg7nlfTfZoqfhgfg7oOdzfZfeZxg7nlfTfZo6fmgcg7oCdzfZfgZ1g7njfLfZpFflgYg7n8d6fZfsZ-g7nae2fZpTfogVg7n7d8fZfoaDg7nceufZpeftgTg7n6d8fZfkaBg7njeifZpwfvgQg7n0d8fZfoaHg7noecfZp6f1gMg7nnd3fZfoaYg7nqeZfZqMfwgGg7nad3fZfjakg7nqeXfZqef2gFg7nWd0fZfaayg7nqeWfZqufwgEg7ncdufZfYa1g7nqeWfZq_fygEg7nndhfZfYa1g7nqeOfZrQfygEg7nzdTfZfYa2g7nsd9fZrgfzgEg7n9dDfZfUa8g7nsdyfZrrgAgEg7oEc-vBfObJg7nsdrfZr3gBgEg7oJc9vBfGbWg7nsdnfZsFgKgEg7oKc9vBe9bhg7nsdmfZsYgMgEg7oKc9vBfQbxg7ntdmfZsqgKgEg7oKc8vBfkb4g7ntdmfZs5gOgEg7oKc8vBfjcLg7ntdmfZtMgFgEg7oKc8vBfYceg7ntdmfZtWgDgEg7oKc8vBfScug7n6drfZtggCgEg7oKc8vBfTc3g7oHdvfZtugCgEg7oKc8vBfYc9g7oSdzfZt4gCgEg7oKc8vBfbdFg7oWdyfZuHf_gEg7oKc8vBfadSg7oQdufZuWftgEg7oKc8vBfldjg7oDdtfZupfugEg7oKc8vBfkdtwjn_dwfZ',
    k: [
      [6222, 0, 1, 'D5K'],
      [11924, 2, 3, 'D5K'],
      [29238, 2, 1, 'D5K'],
      [55804, 3, 1, 'D5K'],
      [59582, 0, 2, 'D5K'],
    ],
    k0: [5, 1, 0, 0],
    l: ['unfair', 'hard', 'medium', 'easy'],
    d: 60000,
  };

  // ── The minute, unpacked ────────────────────────────────────────────────
  const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const code = new Map([...B64].map((c, i) => [c, i]));
  const one = (s, i) => code.get(s[i]);
  const two = (s, i) => ((one(s, i) << 6) | one(s, i + 1)) - 2048;

  // The room's player colours, as on the Dojo: Unfair is Player 1, red.
  const COLORS = ['#e5484d', '#3b82f6', '#f5c518', '#3fb950'];
  const NAMES = { easy: 'Easy', medium: 'Medium', hard: 'Hard', unfair: 'Unfair' };
  const TRAIL = 5000;
  const START = 4200; // just before the first kill, so a new visitor sees one land
  const STILL = 9000; // reduce motion: everyone up and moving, one kill in

  // Samples: [ms, then x, y, z, down per CouchBot].
  const SLOTS = D.l.length;
  const samples = [];
  for (let i = 0; i < D.s.length;) {
    const row = [((one(D.s, i) << 6) | one(D.s, i + 1)) * 20];
    i += 2;
    for (let slot = 0; slot < SLOTS; slot++, i += 6) {
      let y = two(D.s, i + 4);
      const down = y > 500;
      if (down) y -= 1000;
      row.push(two(D.s, i) * 8, y * 8, two(D.s, i + 2) * 8, down);
    }
    samples.push(row);
  }

  // ── Temple in 3/4 view: turned a little off north, heights drawn taller ──
  const YAW = (-22 * Math.PI) / 180;
  const PITCH = (42 * Math.PI) / 180;
  const LIFT = 2.6;
  const SKIRT = 150;
  const cy = Math.cos(YAW);
  const sy = Math.sin(YAW);
  const sp = Math.sin(PITCH);
  const cp = Math.cos(PITCH);
  // x, y (up), z → screen x, screen y, depth.
  const project = (x, y, z) => {
    const xr = x * cy - z * sy;
    const zr = x * sy + z * cy;
    return [xr, zr * sp - y * LIFT * cp, zr * cp + y * LIFT * sp];
  };
  // Lower floors darker, upper ones lighter.
  const shade = (y, k = 1) => {
    const t = Math.max(0, Math.min(1, (y + 469) / 938));
    const c = (from, span) => Math.round((from + span * t) * k);
    return `rgb(${c(22, 82)},${c(29, 99)},${c(41, 125)})`;
  };

  // The floor and its walls once, far to near.
  const polys = [];
  for (let i = 0; i < D.t.length; i += 9) {
    const pts = [];
    let ySum = 0;
    let depth = 0;
    for (let j = i; j < i + 9; j += 3) {
      const [x, z, y] = [D.v[one(D.t, j)], D.v[one(D.t, j + 1)], D.v[one(D.t, j + 2)]];
      const p = project(x, y, z);
      pts.push(p);
      ySum += y;
      depth += p[2];
    }
    polys.push({ pts, fill: shade(ySum / 3), depth: depth / 3, floor: true });
  }
  for (let i = 0; i < D.w.length; i += 6) {
    const [ax, ay, az, bx, by, bz] = Array.from(D.w.slice(i, i + 6), (c) => D.v[code.get(c)]);
    const pts = [project(ax, ay, az), project(bx, by, bz), project(bx, by - SKIRT, bz), project(ax, ay - SKIRT, az)];
    polys.push({ pts, fill: shade((ay + by) / 2, 0.55), depth: (pts[0][2] + pts[1][2]) / 2 - 40, floor: false });
  }
  polys.sort((a, b) => a.depth - b.depth);
  const spots = [];
  for (let i = 0; i < D.p.length; i += 6)
    spots.push(project(two(D.p, i) * 8, two(D.p, i + 4) * 8, two(D.p, i + 2) * 8));
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const poly of polys) {
    for (const [x, y] of poly.pts) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
  }

  // ── Where everyone is at t ──────────────────────────────────────────────
  // The last sample at or before t.
  const at = (t) => {
    let lo = 0;
    let hi = samples.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (samples[mid][0] <= t) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  // A CouchBot between two samples; a downed one stays where it fell.
  const where = (i, slot, t) => {
    const a = samples[i];
    const b = samples[Math.min(i + 1, samples.length - 1)];
    const o = 1 + slot * 4;
    if (a[o + 3]) return { x: a[o], y: a[o + 1], z: a[o + 2], down: true };
    const k = b === a || b[o + 3] ? 0 : Math.max(0, Math.min(1, (t - a[0]) / (b[0] - a[0] || 1)));
    return {
      x: a[o] + (b[o] - a[o]) * k,
      y: a[o + 1] + (b[o + 1] - a[o + 1]) * k,
      z: a[o + 2] + (b[o + 2] - a[o + 2]) * k,
      down: false,
    };
  };

  // ── A map: its canvas, the floor drawn once per size, the CouchBots per frame ──
  const fit = (map) => {
    const box = map.canvas.getBoundingClientRect();
    if (!box.width || !box.height) return false;
    const big = map.big;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const padX = big ? 16 : 10;
    const padTop = big ? 14 : 10;
    const padBottom = big ? 10 : 8;
    map.w = box.width;
    map.h = box.height;
    map.dpr = dpr;
    map.canvas.width = Math.round(box.width * dpr);
    map.canvas.height = Math.round(box.height * dpr);
    map.s = Math.min((box.width - 2 * padX) / (maxX - minX), (box.height - padTop - padBottom) / (maxY - minY));
    map.ox = (box.width - (maxX - minX) * map.s) / 2 - minX * map.s;
    map.oy = padTop + (box.height - padTop - padBottom - (maxY - minY) * map.s) / 2 - minY * map.s;
    const plate = document.createElement('canvas');
    plate.width = map.canvas.width;
    plate.height = map.canvas.height;
    const c = plate.getContext('2d');
    c.scale(dpr, dpr);
    c.lineJoin = 'round';
    for (const poly of polys) {
      c.beginPath();
      poly.pts.forEach(([x, y], i) => (i ? c.lineTo : c.moveTo).call(c, map.ox + x * map.s, map.oy + y * map.s));
      c.closePath();
      c.fillStyle = poly.fill;
      c.strokeStyle = poly.floor ? poly.fill : 'rgba(6,9,14,.55)';
      c.lineWidth = poly.floor ? 0.8 : 0.6;
      c.fill();
      c.stroke();
    }
    c.fillStyle = 'rgba(232,236,241,.55)';
    const r = big ? 2.2 : 1.6;
    for (const [x, y] of spots) {
      const X = map.ox + x * map.s;
      const Y = map.oy + y * map.s;
      c.beginPath();
      c.moveTo(X, Y - r);
      c.lineTo(X + r, Y);
      c.lineTo(X, Y + r);
      c.lineTo(X - r, Y);
      c.fill();
    }
    map.plate = plate;
    return true;
  };

  const draw = (map, t) => {
    if (!map.plate) return;
    const c = map.canvas.getContext('2d');
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, map.canvas.width, map.canvas.height);
    c.drawImage(map.plate, 0, 0);
    c.setTransform(map.dpr, 0, 0, map.dpr, 0, 0);
    const toScreen = (x, y, z) => {
      const [px, py] = project(x, y, z);
      return [map.ox + px * map.s, map.oy + py * map.s];
    };
    const big = map.big;
    const now = at(t);
    const from = at(Math.max(0, t - TRAIL));
    c.lineCap = 'round';
    for (let slot = 0; slot < SLOTS; slot++) {
      const o = 1 + slot * 4;
      // The trail: the last five seconds, fading out behind.
      c.lineWidth = big ? 2 : 1.4;
      c.strokeStyle = COLORS[slot];
      let prev = null;
      for (let j = from; j <= now; j++) {
        const row = samples[j];
        if (row[o + 3]) {
          prev = null;
          continue;
        }
        const point = toScreen(row[o], row[o + 1], row[o + 2]);
        if (prev) {
          c.globalAlpha = 0.12 + (0.6 * (j - from)) / Math.max(1, now - from);
          c.beginPath();
          c.moveTo(prev[0], prev[1]);
          c.lineTo(point[0], point[1]);
          c.stroke();
        }
        prev = point;
      }
      const bot = where(now, slot, t);
      const [X, Y] = toScreen(bot.x, bot.y, bot.z);
      if (bot.down) {
        const r = big ? 4 : 3;
        c.globalAlpha = 0.8;
        c.lineWidth = 2;
        c.beginPath();
        c.moveTo(X - r, Y - r);
        c.lineTo(X + r, Y + r);
        c.moveTo(X + r, Y - r);
        c.lineTo(X - r, Y + r);
        c.stroke();
        c.globalAlpha = 1;
        continue;
      }
      c.globalAlpha = 1;
      const R = big ? 5.2 : 3.8;
      c.shadowColor = COLORS[slot];
      c.shadowBlur = big ? 12 : 8;
      c.fillStyle = '#0b0f15';
      c.beginPath();
      c.arc(X, Y, R + 1.8, 0, Math.PI * 2);
      c.fill();
      c.shadowBlur = 0;
      c.fillStyle = COLORS[slot];
      c.beginPath();
      c.arc(X, Y, R, 0, Math.PI * 2);
      c.fill();
    }
    c.globalAlpha = 1;
  };

  // ── The play-by-play and the kills, beside the big map ───────────────────
  const CB = window.KNCouchBots;
  const ORDER = [...D.l.keys()].reverse(); // Easy first, Unfair last
  // Beside each level's kills, in its player's colour.
  const CROSSHAIR =
    '<svg viewBox="0 0 12 12" aria-hidden="true"><circle cx="6" cy="6" r="3.6" fill="none" stroke="currentColor"' +
    ' stroke-width="1.4"/><path d="M6 0v3.4M6 8.6V12M0 6h3.4M8.6 6H12" stroke="currentColor" stroke-width="1.4"/></svg>';
  const legendChip = (slot, kills) => {
    const level = D.l[slot];
    const mark = CB ? CB.label(level) : NAMES[level];
    return (
      `<span class="dt-chip" style="--c:${COLORS[slot]}"><span class="dt-dot"></span>${mark}` +
      `<b title="Kills">${CROSSHAIR}${kills}</b></span>`
    );
  };
  const feedLine = ([, by, on, weapon]) => {
    const li = document.createElement('li');
    li.style.setProperty('--c', COLORS[by]);
    const who = (slot) => {
      const b = document.createElement('b');
      b.textContent = NAMES[D.l[slot]];
      return b;
    };
    const line = document.createElement('span');
    line.append(who(by), ' took out ', who(on), ` with the ${weapon}.`);
    li.append(line);
    return li;
  };

  const story = (feed, legend) => {
    let kills = D.k0.slice();
    const show = () => {
      if (legend) legend.innerHTML = ORDER.map((slot) => legendChip(slot, kills[slot])).join('');
    };
    const add = (kill, fresh) => {
      if (!feed) return;
      const li = feedLine(kill);
      if (fresh) li.className = 'fresh';
      feed.prepend(li);
      while (feed.children.length > 3) feed.lastChild.remove();
    };
    // The end of the minute before, oldest first: the loop's last few kills.
    for (const kill of D.k.slice(-3)) add(kill, false);
    show();
    let last = -1;
    return (t) => {
      if (t < last) {
        kills = D.k0.slice(); // a new loop: the minute starts again
        last = -1;
      }
      for (const kill of D.k) {
        if (kill[0] > last && kill[0] <= t) {
          kills[kill[1]] += 1;
          add(kill, last >= 0);
          show();
        }
      }
      last = t;
    };
  };

  // ── Running: one clock, which runs only while a map is on screen ─────────
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const maps = [];
  let clock = START;
  let lastFrame = 0;
  let running = false;

  const frame = (now) => {
    const showing = maps.filter((map) => map.seen);
    if (!showing.length || reduce.matches) {
      running = false;
      return;
    }
    clock += lastFrame ? Math.min(100, now - lastFrame) : 0;
    lastFrame = now;
    const t = clock % D.d;
    for (const map of showing) {
      map.tell?.(t);
      draw(map, t);
    }
    requestAnimationFrame(frame);
  };
  const run = () => {
    if (reduce.matches) {
      for (const map of maps) {
        map.tell?.(STILL);
        draw(map, STILL);
      }
      return;
    }
    if (running) return;
    running = true;
    lastFrame = 0;
    requestAnimationFrame(frame);
  };
  reduce.addEventListener('change', run);

  const seen = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const map = maps.find((m) => m.canvas === entry.target);
      if (map) map.seen = entry.isIntersecting;
    }
    run();
  });
  const sized = new ResizeObserver((entries) => {
    for (const entry of entries) {
      const map = maps.find((m) => m.canvas === entry.target);
      if (map && fit(map)) draw(map, reduce.matches ? STILL : clock % D.d);
    }
  });

  window.LCTemple = {
    /** Draws the Temple in `canvas` (data-temple="big" or "thumb"), with the play-by-play in `feed` and the kills in `legend`. */
    mount(canvas, { feed = null, legend = null } = {}) {
      if (maps.some((m) => m.canvas === canvas)) return;
      const map = { canvas, big: canvas.dataset.temple === 'big', seen: false, plate: null };
      if (feed || legend) map.tell = story(feed, legend);
      maps.push(map);
      if (fit(map)) draw(map, reduce.matches ? STILL : clock % D.d);
      sized.observe(canvas);
      seen.observe(canvas);
    },
  };
})();
