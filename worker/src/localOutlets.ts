/**
 * Curated local news RSS registry for Cloudflare Worker `/v1/fetch-news` geo queries.
 *
 * Synchronized 1-to-1 with `registries/local_outlets.json` and bundled directly
 * into the Worker artifact so Wrangler runs with zero external filesystem reads.
 */

export interface LocalOutletFeed {
  name: string;
  url: string;
  kind: "newspaper" | "tv" | "npr" | "nonprofit" | "local" | "public";
}

export interface LocalMetroEntry {
  key: string;
  label: string;
  /** Optional 2-letter US state/DC code (lowercase) for disambiguation (e.g. Portland ME vs OR). */
  usState?: string;
  aliases: readonly string[];
  feeds: readonly LocalOutletFeed[];
}

const US_STATE_NAME_TO_CODE: Record<string, string> = {
  alabama: "al", alaska: "ak", arizona: "az", arkansas: "ar", california: "ca",
  colorado: "co", connecticut: "ct", delaware: "de", florida: "fl", georgia: "ga",
  hawaii: "hi", idaho: "id", illinois: "il", indiana: "in", iowa: "ia",
  kansas: "ks", kentucky: "ky", louisiana: "la", maine: "me", maryland: "md",
  massachusetts: "ma", michigan: "mi", minnesota: "mn", mississippi: "ms", missouri: "mo",
  montana: "mt", nebraska: "ne", nevada: "nv", "new hampshire": "nh", "new jersey": "nj",
  "new mexico": "nm", "new york": "ny", "north carolina": "nc", "north dakota": "nd",
  ohio: "oh", oklahoma: "ok", oregon: "or", pennsylvania: "pa", "rhode island": "ri",
  "south carolina": "sc", "south dakota": "sd", tennessee: "tn", texas: "tx", utah: "ut",
  vermont: "vt", virginia: "va", washington: "wa", "west virginia": "wv",
  wisconsin: "wi", wyoming: "wy", "district of columbia": "dc",
};

const US_STATE_CODES = new Set(Object.values(US_STATE_NAME_TO_CODE));

export const LOCAL_OUTLET_METROS: readonly LocalMetroEntry[] = [
  {
    key: "san_jose_ca",
    label: "San Jose / Bay Area, CA",
    usState: "ca",
    aliases: [
      "san jose", "san jose ca", "san jose california", "silicon valley",
      "santa clara", "santa clara county", "sunnyvale", "mountain view",
      "palo alto", "cupertino", "milpitas", "campbell", "los gatos",
      "fremont", "south bay", "bay area",
    ],
    feeds: [
      { name: "San Jose Spotlight", url: "https://sanjosespotlight.com/feed/", kind: "nonprofit" },
      { name: "KQED News", url: "https://ww2.kqed.org/news/feed/", kind: "npr" },
      { name: "NBC Bay Area", url: "https://www.nbcbayarea.com/news/local/?rss=y", kind: "tv" },
      { name: "San Jose Inside", url: "https://www.sanjoseinside.com/feed/", kind: "local" },
    ],
  },
  {
    key: "san_francisco_ca",
    label: "San Francisco, CA",
    usState: "ca",
    aliases: [
      "san francisco", "san francisco ca", "san francisco california",
      "sf", "oakland", "berkeley", "east bay", "marin",
    ],
    feeds: [
      { name: "Mission Local", url: "https://missionlocal.org/feed/", kind: "nonprofit" },
      { name: "KQED News", url: "https://ww2.kqed.org/news/feed/", kind: "npr" },
      { name: "The San Francisco Standard", url: "https://sfstandard.com/feed/", kind: "local" },
      { name: "SFGate Bay Area", url: "https://www.sfgate.com/bayarea/feed/Bay-Area-News-429.php", kind: "newspaper" },
    ],
  },
  {
    key: "boston_ma",
    label: "Boston, MA",
    usState: "ma",
    aliases: [
      "boston", "boston ma", "boston massachusetts", "cambridge ma",
      "somerville", "brookline", "greater boston", "massachusetts",
    ],
    feeds: [
      { name: "WBUR", url: "https://www.wbur.org/feed", kind: "npr" },
      { name: "Boston.com", url: "https://www.boston.com/feed/", kind: "newspaper" },
      { name: "Commonwealth Beacon", url: "https://commonwealthbeacon.org/feed/", kind: "nonprofit" },
      { name: "GBH News", url: "https://www.wgbh.org/news.rss", kind: "npr" },
    ],
  },
  {
    key: "nyc",
    label: "New York City, NY",
    usState: "ny",
    aliases: [
      "new york", "new york ny", "new york city", "nyc", "manhattan",
      "brooklyn", "queens", "bronx", "staten island", "jersey city", "hoboken",
    ],
    feeds: [
      { name: "Gothamist", url: "https://gothamist.com/feed", kind: "npr" },
      { name: "THE CITY", url: "https://www.thecity.nyc/feed/", kind: "nonprofit" },
      { name: "NBC New York", url: "https://www.nbcnewyork.com/news/local/?rss=y", kind: "tv" },
      { name: "amNewYork", url: "https://www.amny.com/feed/", kind: "newspaper" },
    ],
  },
  {
    key: "chicago_il",
    label: "Chicago, IL",
    usState: "il",
    aliases: [
      "chicago", "chicago il", "chicago illinois", "chicagoland",
      "evanston", "oak park", "naperville", "illinois",
    ],
    feeds: [
      { name: "Block Club Chicago", url: "https://blockclubchicago.org/feed/", kind: "nonprofit" },
      { name: "Chicago Sun-Times", url: "https://chicago.suntimes.com/rss/index.xml", kind: "newspaper" },
      { name: "WTTW News", url: "https://news.wttw.com/rss.xml", kind: "npr" },
      { name: "NBC 5 Chicago", url: "https://www.nbcchicago.com/news/local/?rss=y", kind: "tv" },
    ],
  },
  {
    key: "phoenix_az",
    label: "Phoenix, AZ",
    usState: "az",
    aliases: [
      "phoenix", "phoenix az", "phoenix arizona", "scottsdale", "tempe",
      "mesa", "mesa az", "chandler", "gilbert", "glendale az", "peoria az",
      "maricopa", "arizona",
    ],
    feeds: [
      { name: "KJZZ", url: "https://www.kjzz.org/news.rss", kind: "npr" },
      { name: "Arizona Mirror", url: "https://azmirror.com/feed/", kind: "nonprofit" },
      { name: "ABC15 Arizona", url: "https://www.abc15.com/news/local-news.rss", kind: "tv" },
      { name: "AZFamily", url: "https://www.azfamily.com/arc/outboundfeeds/rss/?outputType=xml", kind: "tv" },
    ],
  },
  {
    key: "des_moines_ia",
    label: "Des Moines / Iowa",
    usState: "ia",
    aliases: [
      "des moines", "des moines ia", "des moines iowa", "iowa", "iowa city",
      "cedar rapids", "west des moines", "ankeny", "davenport", "waterloo",
    ],
    feeds: [
      { name: "Iowa Capital Dispatch", url: "https://iowacapitaldispatch.com/feed/", kind: "nonprofit" },
      { name: "Iowa Public Radio", url: "https://www.iowapublicradio.org/news.rss", kind: "npr" },
      { name: "KCCI Des Moines", url: "https://www.kcci.com/topstories-rss", kind: "tv" },
      { name: "WHO 13 Des Moines", url: "https://who13.com/feed/", kind: "tv" },
    ],
  },
  {
    key: "ames_ia",
    label: "Ames, IA",
    usState: "ia",
    aliases: ["ames", "ames ia", "ames iowa", "story county"],
    feeds: [
      { name: "Iowa State Daily", url: "https://iowastatedaily.com/feed/", kind: "newspaper" },
      { name: "KCCI Central Iowa", url: "https://www.kcci.com/topstories-rss", kind: "tv" },
      { name: "Iowa Capital Dispatch", url: "https://iowacapitaldispatch.com/feed/", kind: "nonprofit" },
      { name: "Radio Iowa", url: "https://www.radioiowa.com/feed/", kind: "local" },
    ],
  },
  {
    key: "bend_or",
    label: "Bend, OR",
    usState: "or",
    aliases: ["bend", "bend or", "bend oregon", "redmond or", "deschutes", "central oregon"],
    feeds: [
      { name: "KTVZ NewsChannel 21", url: "https://ktvz.com/feed/", kind: "tv" },
      { name: "OPB News", url: "https://www.opb.org/arc/outboundfeeds/rss/?outputType=xml", kind: "npr" },
      { name: "Oregon Capital Chronicle", url: "https://oregoncapitalchronicle.com/feed/", kind: "nonprofit" },
    ],
  },
  {
    key: "tampa_fl",
    label: "Tampa Bay, FL",
    usState: "fl",
    aliases: [
      "tampa", "tampa fl", "tampa florida", "tampa bay", "st petersburg",
      "st petersburg fl", "clearwater", "hillsborough", "pinellas", "sarasota",
    ],
    feeds: [
      { name: "WUSF Public Media", url: "https://www.wusf.org/news.rss", kind: "npr" },
      { name: "WFLA News Channel 8", url: "https://www.wfla.com/feed/", kind: "tv" },
      { name: "ABC Action News Tampa Bay", url: "https://www.abcactionnews.com/news/region-hillsborough.rss", kind: "tv" },
      { name: "Florida Phoenix", url: "https://floridaphoenix.com/feed/", kind: "nonprofit" },
    ],
  },
  {
    key: "austin_tx",
    label: "Austin, TX",
    usState: "tx",
    aliases: [
      "austin", "austin tx", "austin texas", "round rock", "cedar park",
      "pflugerville", "travis county", "central texas",
    ],
    feeds: [
      { name: "KXAN Austin", url: "https://www.kxan.com/feed/", kind: "tv" },
      { name: "Austin Monitor", url: "https://www.austinmonitor.com/feed/", kind: "nonprofit" },
      { name: "KUT News", url: "https://www.kut.org/news.rss", kind: "npr" },
      { name: "The Texas Tribune", url: "https://feeds.texastribune.org/feeds/main/", kind: "nonprofit" },
    ],
  },
  {
    key: "denver_co",
    label: "Denver, CO",
    usState: "co",
    aliases: [
      "denver", "denver co", "denver colorado", "boulder", "aurora co",
      "lakewood co", "arvada", "golden co", "front range", "colorado",
    ],
    feeds: [
      { name: "Denverite", url: "https://denverite.com/feed/", kind: "nonprofit" },
      { name: "Colorado Public Radio", url: "https://www.cpr.org/feed/", kind: "npr" },
      { name: "The Colorado Sun", url: "https://coloradosun.com/feed/", kind: "newspaper" },
      { name: "KDVR FOX31 Denver", url: "https://kdvr.com/feed/", kind: "tv" },
    ],
  },
  {
    key: "seattle_wa",
    label: "Seattle, WA",
    usState: "wa",
    aliases: [
      "seattle", "seattle wa", "seattle washington", "bellevue", "redmond wa",
      "kirkland", "tacoma", "puget sound", "king county",
    ],
    feeds: [
      { name: "The Seattle Times", url: "https://www.seattletimes.com/seattle-news/feed/", kind: "newspaper" },
      { name: "KUOW", url: "https://www.kuow.org/news.rss", kind: "npr" },
      { name: "The Urbanist", url: "https://www.theurbanist.org/feed/", kind: "nonprofit" },
      { name: "FOX 13 Seattle", url: "https://www.fox13seattle.com/rss/category/news", kind: "tv" },
    ],
  },
  {
    key: "columbus_oh",
    label: "Columbus, OH",
    usState: "oh",
    aliases: [
      "columbus", "columbus oh", "columbus ohio", "dublin oh", "westerville",
      "franklin county", "central ohio", "ohio",
    ],
    feeds: [
      { name: "WOSU Public Media", url: "https://www.wosu.org/news.rss", kind: "npr" },
      { name: "NBC4i Columbus", url: "https://www.nbc4i.com/feed/", kind: "tv" },
      { name: "Ohio Capital Journal", url: "https://ohiocapitaljournal.com/feed/", kind: "nonprofit" },
      { name: "Columbus Underground", url: "https://columbusunderground.com/feed/", kind: "local" },
    ],
  },
  {
    key: "atlanta_ga",
    label: "Atlanta, GA",
    usState: "ga",
    aliases: [
      "atlanta", "atlanta ga", "atlanta georgia", "decatur ga", "marietta",
      "sandy springs", "alpharetta", "fulton county", "metro atlanta", "georgia",
    ],
    feeds: [
      { name: "WABE Atlanta", url: "https://www.wabe.org/news/feed/", kind: "npr" },
      { name: "Capital B Atlanta", url: "https://atlanta.capitalbnews.org/feed/", kind: "nonprofit" },
      { name: "FOX 5 Atlanta", url: "https://www.fox5atlanta.com/rss/category/news", kind: "tv" },
      { name: "Georgia Recorder", url: "https://georgiarecorder.com/feed/", kind: "nonprofit" },
    ],
  },
  {
    key: "portland_me",
    label: "Portland, ME",
    usState: "me",
    aliases: [
      "portland me", "portland maine", "south portland", "westbrook me",
      "cumberland county", "maine",
    ],
    feeds: [
      { name: "Portland Press Herald", url: "https://www.pressherald.com/feed/", kind: "newspaper" },
      { name: "Maine Morning Star", url: "https://mainemorningstar.com/feed/", kind: "nonprofit" },
      { name: "WMTW News 8 Portland", url: "https://www.wmtw.com/topstories-rss", kind: "tv" },
      { name: "Bangor Daily News", url: "https://www.bangordailynews.com/feed/", kind: "newspaper" },
    ],
  },
  {
    key: "portland_or",
    label: "Portland, OR",
    usState: "or",
    aliases: [
      "portland", "portland or", "portland oregon", "beaverton",
      "hillsboro", "multnomah", "oregon",
    ],
    feeds: [
      { name: "OregonLive", url: "https://www.oregonlive.com/arc/outboundfeeds/rss/?outputType=xml", kind: "newspaper" },
      { name: "OPB News", url: "https://www.opb.org/arc/outboundfeeds/rss/?outputType=xml", kind: "npr" },
      { name: "KOIN 6 Portland", url: "https://www.koin.com/feed/", kind: "tv" },
    ],
  },
  {
    key: "los_angeles_ca",
    label: "Los Angeles, CA",
    usState: "ca",
    aliases: [
      "los angeles", "los angeles ca", "los angeles california", "la",
      "santa monica", "pasadena", "burbank", "long beach", "culver city",
      "glendale ca", "socal",
    ],
    feeds: [
      { name: "LAist", url: "https://laist.com/index.rss", kind: "npr" },
      { name: "Los Angeles Times California", url: "https://www.latimes.com/california/rss2.0.xml", kind: "newspaper" },
      { name: "NBC4 Los Angeles", url: "https://www.nbclosangeles.com/news/local/?rss=y", kind: "tv" },
      { name: "KTLA 5", url: "https://ktla.com/feed/", kind: "tv" },
    ],
  },
  {
    key: "washington_dc",
    label: "Washington, DC",
    usState: "dc",
    aliases: [
      "washington dc", "washington d c", "washington district of columbia",
      "dc", "arlington va", "alexandria va", "bethesda", "silver spring", "dmv",
    ],
    feeds: [
      { name: "WTOP News", url: "https://wtop.com/feed/", kind: "local" },
      { name: "WAMU 88.5", url: "https://wamu.org/feed/", kind: "npr" },
      { name: "The 51st", url: "https://51st.news/rss/", kind: "nonprofit" },
      { name: "NBC4 Washington", url: "https://www.nbcwashington.com/news/local/?rss=y", kind: "tv" },
    ],
  },
  {
    key: "dallas_tx",
    label: "Dallas-Fort Worth, TX",
    usState: "tx",
    aliases: [
      "dallas", "dallas tx", "dallas texas", "fort worth", "dfw",
      "plano", "irving", "arlington tx", "frisco", "richardson",
    ],
    feeds: [
      { name: "CBS News Texas", url: "https://www.cbsnews.com/texas/latest/rss/local-news", kind: "tv" },
      { name: "FOX 4 Dallas-Fort Worth", url: "https://www.fox4news.com/rss/category/news", kind: "tv" },
      { name: "Dallas Free Press", url: "https://dallasfreepress.com/feed/", kind: "nonprofit" },
      { name: "D Magazine", url: "https://www.dmagazine.com/feed/", kind: "local" },
    ],
  },
  {
    key: "houston_tx",
    label: "Houston, TX",
    usState: "tx",
    aliases: [
      "houston", "houston tx", "houston texas", "sugar land",
      "the woodlands", "katy", "pasadena tx", "harris county",
    ],
    feeds: [
      { name: "Houston Public Media", url: "https://www.houstonpublicmedia.org/feed/", kind: "npr" },
      { name: "Houston Landing", url: "https://houstonlanding.org/feed/", kind: "nonprofit" },
      { name: "ABC13 Houston", url: "https://abc13.com/feed/", kind: "tv" },
      { name: "Click2Houston", url: "https://www.click2houston.com/arc/outboundfeeds/rss/category/news/local/?outputType=xml", kind: "tv" },
    ],
  },
  {
    key: "minneapolis_mn",
    label: "Minneapolis-St. Paul, MN",
    usState: "mn",
    aliases: [
      "minneapolis", "minneapolis mn", "minneapolis minnesota", "st paul",
      "saint paul", "twin cities", "bloomington mn", "hennepin", "minnesota",
    ],
    feeds: [
      { name: "MinnPost", url: "https://www.minnpost.com/feed/", kind: "nonprofit" },
      { name: "Sahan Journal", url: "https://sahanjournal.com/feed/", kind: "nonprofit" },
      { name: "CBS News Minnesota", url: "https://www.cbsnews.com/minnesota/latest/rss/local-news", kind: "tv" },
      { name: "Minnesota Reformer", url: "https://minnesotareformer.com/feed/", kind: "nonprofit" },
    ],
  },
  {
    key: "miami_fl",
    label: "Miami, FL",
    usState: "fl",
    aliases: [
      "miami", "miami fl", "miami florida", "miami beach", "fort lauderdale",
      "coral gables", "broward", "miami dade", "south florida",
    ],
    feeds: [
      { name: "NBC 6 South Florida", url: "https://www.nbcmiami.com/news/local/?rss=y", kind: "tv" },
      { name: "WSVN 7News Miami", url: "https://wsvn.com/feed/", kind: "tv" },
      { name: "Miami New Times", url: "https://www.miaminewtimes.com/miami/Rss.xml", kind: "local" },
      { name: "Florida Phoenix", url: "https://floridaphoenix.com/feed/", kind: "nonprofit" },
    ],
  },
  {
    key: "philadelphia_pa",
    label: "Philadelphia, PA",
    usState: "pa",
    aliases: [
      "philadelphia", "philadelphia pa", "philadelphia pennsylvania",
      "philly", "delaware valley", "pennsylvania",
    ],
    feeds: [
      { name: "WHYY News", url: "https://whyy.org/feed/", kind: "npr" },
      { name: "Billy Penn", url: "https://billypenn.com/feed/", kind: "nonprofit" },
      { name: "NBC10 Philadelphia", url: "https://www.nbcphiladelphia.com/news/local/?rss=y", kind: "tv" },
      { name: "6abc Philadelphia", url: "https://6abc.com/feed/", kind: "tv" },
    ],
  },
  {
    key: "detroit_mi",
    label: "Detroit, MI",
    usState: "mi",
    aliases: [
      "detroit", "detroit mi", "detroit michigan", "dearborn", "ann arbor",
      "royal oak", "wayne county", "metro detroit", "michigan",
    ],
    feeds: [
      { name: "BridgeDetroit", url: "https://www.bridgedetroit.com/feed/", kind: "nonprofit" },
      { name: "WDET 101.9 FM", url: "https://wdet.org/feed/", kind: "npr" },
      { name: "Outlier Media", url: "https://outliermedia.org/feed/", kind: "nonprofit" },
      { name: "ClickOnDetroit WDIV", url: "https://www.clickondetroit.com/arc/outboundfeeds/rss/category/news/local/?outputType=xml", kind: "tv" },
    ],
  },
  {
    key: "berlin_de",
    label: "Berlin, Germany",
    aliases: ["berlin", "berlin de", "berlin germany", "potsdam"],
    feeds: [
      { name: "The Local Germany", url: "https://feeds.thelocal.com/rss/de", kind: "local" },
      { name: "DW Germany", url: "https://rss.dw.com/xml/rss-en-ger", kind: "public" },
      { name: "Berlin Spectator", url: "https://berlinspectator.com/feed/", kind: "local" },
    ],
  },
  {
    key: "london_uk",
    label: "London, UK",
    aliases: ["london", "london uk", "london england", "greater london"],
    feeds: [
      { name: "BBC News London", url: "https://feeds.bbci.co.uk/news/england/london/rss.xml", kind: "public" },
      { name: "Evening Standard London", url: "https://www.standard.co.uk/news/london/rss", kind: "newspaper" },
      { name: "Londonist", url: "https://londonist.com/feed", kind: "local" },
      { name: "On London", url: "https://www.onlondon.co.uk/feed/", kind: "nonprofit" },
    ],
  },
  {
    key: "toronto_ca",
    label: "Toronto, Canada",
    aliases: [
      "toronto", "toronto on", "toronto ontario", "toronto canada",
      "gta", "mississauga", "scarborough", "north york", "ontario",
    ],
    feeds: [
      { name: "CBC Toronto", url: "https://www.cbc.ca/webfeed/rss/rss-canada-toronto", kind: "public" },
      { name: "CityNews Toronto", url: "https://toronto.citynews.ca/feed/", kind: "tv" },
      { name: "TorontoToday", url: "https://www.torontotoday.ca/rss", kind: "local" },
      { name: "Spacing Toronto", url: "https://spacing.ca/toronto/feed/", kind: "nonprofit" },
    ],
  },
  {
    key: "bengaluru_in",
    label: "Bengaluru, India",
    aliases: ["bengaluru", "bengaluru in", "bengaluru india", "bangalore", "bangalore india", "karnataka"],
    feeds: [
      { name: "The Hindu Bengaluru", url: "https://www.thehindu.com/news/cities/bangalore/feeder/default.rss", kind: "newspaper" },
      { name: "Indian Express Bengaluru", url: "https://indianexpress.com/section/cities/bangalore/feed/", kind: "newspaper" },
      { name: "Hindustan Times Bengaluru", url: "https://www.hindustantimes.com/feeds/rss/cities/bengaluru-news/rssfeed.xml", kind: "newspaper" },
      { name: "Times of India Bengaluru", url: "https://timesofindia.indiatimes.com/rssfeeds/-2128833038.cms", kind: "newspaper" },
    ],
  },
  {
    key: "mumbai_in",
    label: "Mumbai, India",
    aliases: ["mumbai", "mumbai in", "mumbai india", "bombay", "navi mumbai", "thane", "maharashtra"],
    feeds: [
      { name: "The Hindu Mumbai", url: "https://www.thehindu.com/news/cities/mumbai/feeder/default.rss", kind: "newspaper" },
      { name: "Indian Express Mumbai", url: "https://indianexpress.com/section/cities/mumbai/feed/", kind: "newspaper" },
      { name: "Mid-Day Mumbai", url: "https://www.mid-day.com/Resources/midday/rss/mumbai-news.xml", kind: "newspaper" },
      { name: "Hindustan Times Mumbai", url: "https://www.hindustantimes.com/feeds/rss/cities/mumbai-news/rssfeed.xml", kind: "newspaper" },
    ],
  },
  {
    key: "delhi_in",
    label: "Delhi / NCR, India",
    aliases: ["delhi", "delhi in", "delhi india", "new delhi", "new delhi india", "delhi ncr", "ncr", "gurugram", "gurgaon", "noida"],
    feeds: [
      { name: "The Hindu Delhi", url: "https://www.thehindu.com/news/cities/Delhi/feeder/default.rss", kind: "newspaper" },
      { name: "Indian Express Delhi", url: "https://indianexpress.com/section/cities/delhi/feed/", kind: "newspaper" },
      { name: "Hindustan Times Delhi", url: "https://www.hindustantimes.com/feeds/rss/cities/delhi-news/rssfeed.xml", kind: "newspaper" },
      { name: "Times of India Delhi", url: "https://timesofindia.indiatimes.com/rssfeeds/-2128839596.cms", kind: "newspaper" },
    ],
  },
  {
    key: "hyderabad_in",
    label: "Hyderabad, India",
    aliases: ["hyderabad", "hyderabad in", "hyderabad india", "secunderabad", "telangana"],
    feeds: [
      { name: "The Hindu Hyderabad", url: "https://www.thehindu.com/news/cities/Hyderabad/feeder/default.rss", kind: "newspaper" },
      { name: "Indian Express Hyderabad", url: "https://indianexpress.com/section/cities/hyderabad/feed/", kind: "newspaper" },
      { name: "Telangana Today", url: "https://telanganatoday.com/feed", kind: "newspaper" },
      { name: "The Siasat Daily", url: "https://www.siasat.com/feed/", kind: "newspaper" },
    ],
  },
  {
    key: "rotterdam_nl",
    label: "Rotterdam / Netherlands",
    aliases: ["rotterdam", "rotterdam nl", "rotterdam netherlands", "amsterdam", "netherlands", "holland"],
    feeds: [
      { name: "NL Times", url: "https://nltimes.nl/rssfeed2", kind: "newspaper" },
      { name: "DutchNews.nl", url: "https://www.dutchnews.nl/feed/", kind: "newspaper" },
    ],
  },
  {
    key: "oslo_no",
    label: "Oslo, Norway",
    aliases: ["oslo", "oslo no", "oslo norway", "norway", "bergen"],
    feeds: [
      { name: "The Local Norway", url: "https://feeds.thelocal.com/rss/no", kind: "newspaper" },
      { name: "Life in Norway", url: "https://www.lifeinnorway.net/feed/", kind: "local" },
    ],
  },
  {
    key: "seville_es",
    label: "Seville / Spain",
    aliases: ["seville", "sevilla", "seville es", "seville spain", "madrid", "barcelona", "andalusia", "spain"],
    feeds: [
      { name: "El Pais English", url: "https://feeds.elpais.com/mrss-s/pages/ep/site/english.elpais.com/portada", kind: "newspaper" },
      { name: "The Olive Press", url: "https://www.theolivepress.es/feed/", kind: "newspaper" },
    ],
  },
  {
    key: "halifax_ca",
    label: "Halifax / Atlantic Canada",
    aliases: ["halifax", "halifax ns", "halifax canada", "halifax nova scotia", "nova scotia", "atlantic canada"],
    feeds: [
      { name: "CBC Nova Scotia", url: "https://www.cbc.ca/webfeed/rss/rss-canada-novascotia", kind: "public" },
      { name: "SaltWire Halifax", url: "https://www.saltwire.com/halifax/feed/", kind: "newspaper" },
    ],
  },
  {
    key: "montreal_ca",
    label: "Montréal, Canada",
    aliases: ["montreal", "montreal qc", "montreal quebec", "montreal canada", "quebec"],
    feeds: [
      { name: "CBC Montreal", url: "https://www.cbc.ca/webfeed/rss/rss-canada-montreal", kind: "public" },
      { name: "Montreal Gazette", url: "https://montrealgazette.com/feed", kind: "newspaper" },
    ],
  },
  {
    key: "vienna_at",
    label: "Vienna, Austria",
    aliases: ["vienna", "vienna at", "vienna austria", "wien", "austria"],
    feeds: [
      { name: "The Local Austria", url: "https://feeds.thelocal.com/rss/at", kind: "newspaper" },
      { name: "Vienna Online English", url: "https://www.vindobona.org/rss/news", kind: "local" },
    ],
  },
  {
    key: "edinburgh_uk",
    label: "Edinburgh / Scotland",
    aliases: ["edinburgh", "edinburgh uk", "edinburgh gb", "edinburgh scotland", "glasgow", "scotland"],
    feeds: [
      { name: "BBC News Scotland", url: "https://feeds.bbci.co.uk/news/scotland/rss.xml", kind: "public" },
      { name: "The Scotsman", url: "https://www.scotsman.com/rss", kind: "newspaper" },
    ],
  },
  {
    key: "dublin_ie",
    label: "Dublin / Cork, Ireland",
    aliases: ["dublin", "dublin ie", "dublin ireland", "cork", "cork ireland", "ireland"],
    feeds: [
      { name: "RTE News Ireland", url: "https://www.rte.ie/feeds/rss/?index=/news/", kind: "public" },
      { name: "The Irish Times", url: "https://www.irishtimes.com/cmlink/news-1.1319192", kind: "newspaper" },
    ],
  },
  {
    key: "zurich_ch",
    label: "Zurich / Switzerland",
    aliases: ["zurich", "zurich ch", "zurich switzerland", "geneva", "basel", "switzerland"],
    feeds: [
      { name: "SWI swissinfo.ch", url: "https://www.swissinfo.ch/eng/rss/top-news", kind: "public" },
      { name: "The Local Switzerland", url: "https://feeds.thelocal.com/rss/ch", kind: "newspaper" },
    ],
  },
  {
    key: "singapore_sg",
    label: "Singapore",
    aliases: ["singapore", "singapore sg"],
    feeds: [
      { name: "Channel NewsAsia Singapore", url: "https://www.channelnewsasia.com/api/v1/rss-outbound-feed?_format=xml&category=10416", kind: "tv" },
      { name: "The Straits Times Singapore", url: "https://www.straitstimes.com/news/singapore/rss.xml", kind: "newspaper" },
    ],
  },
  {
    key: "tokyo_jp",
    label: "Tokyo / Kyoto, Japan",
    aliases: ["tokyo", "tokyo jp", "tokyo japan", "kyoto", "kyoto japan", "osaka", "japan"],
    feeds: [
      { name: "Japan Today", url: "https://japantoday.com/feed/atom", kind: "newspaper" },
      { name: "NHK World Japan", url: "https://www3.nhk.or.jp/rss/news/cat0.xml", kind: "public" },
    ],
  },
];

const ALIAS_INDEX = new Map<string, LocalMetroEntry>();
for (const metro of LOCAL_OUTLET_METROS) {
  for (const alias of metro.aliases) {
    if (!ALIAS_INDEX.has(alias)) {
      ALIAS_INDEX.set(alias, metro);
    }
  }
}

function normalizeGeoString(raw: string): string {
  return (raw || "")
    .toLowerCase()
    .replace(/\b(?:u\.?s\.?a\.?|united\s+states)\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractExplicitUsState(raw: string): string | null {
  const parts = (raw || "").split(",").map((p) => normalizeGeoString(p)).filter(Boolean);
  for (let i = 1; i < parts.length; i += 1) {
    const seg = parts[i];
    if (US_STATE_CODES.has(seg)) return seg;
    if (US_STATE_NAME_TO_CODE[seg]) return US_STATE_NAME_TO_CODE[seg];
    // Handle e.g. "Portland, ME USA" -> first word "me"
    const firstWord = seg.split(" ")[0];
    if (US_STATE_CODES.has(firstWord)) return firstWord;
  }
  // Handle unpunctuated "Portland ME" or "Ames IA"
  const full = normalizeGeoString(raw);
  const words = full.split(" ");
  if (words.length >= 2) {
    const last = words[words.length - 1];
    if (US_STATE_CODES.has(last)) return last;
    if (US_STATE_NAME_TO_CODE[last]) return US_STATE_NAME_TO_CODE[last];
    const lastTwo = words.slice(-2).join(" ");
    if (US_STATE_NAME_TO_CODE[lastTwo]) return US_STATE_NAME_TO_CODE[lastTwo];
  }
  return null;
}

/**
 * Resolve a normalized city/state string (e.g. "San Jose, CA", "Ames, Iowa",
 * "Portland, ME", "Bengaluru, India") to its curated metro entry.
 */
export function lookupLocalMetro(cityOrRegion: string): LocalMetroEntry | null {
  const full = normalizeGeoString(cityOrRegion);
  if (!full) return null;

  // 1. Exact full match (handles "portland me", "ames iowa", "san jose ca", etc.)
  const exact = ALIAS_INDEX.get(full);
  if (exact) return exact;

  const explicitState = extractExplicitUsState(cityOrRegion);
  const commaParts = (cityOrRegion || "")
    .split(",")
    .map((p) => normalizeGeoString(p))
    .filter(Boolean);
  const primaryCity = commaParts[0] || full;

  // 2. Try "<primaryCity> <explicitState>" (handles "Portland, Maine, USA" -> "portland me")
  if (explicitState) {
    const cityPlusState = ALIAS_INDEX.get(`${primaryCity} ${explicitState}`);
    if (cityPlusState) return cityPlusState;
  }

  // 3. Try primary city segment (e.g. "Bengaluru, Karnataka, India" -> "bengaluru"),
  //    but guard against cross-state collisions (e.g. "Columbus, GA" != "columbus_oh").
  const cityHit = ALIAS_INDEX.get(primaryCity);
  if (cityHit) {
    if (!explicitState || !cityHit.usState || cityHit.usState === explicitState) {
      return cityHit;
    }
  }

  // 4. Try multi-part containment for phrases like "San Jose / Bay Area" or "Greater Boston Area"
  for (const metro of LOCAL_OUTLET_METROS) {
    if (explicitState && metro.usState && metro.usState !== explicitState) continue;
    for (const alias of metro.aliases) {
      if (alias.length < 4) continue;
      if (` ${full} `.includes(` ${alias} `)) {
        return metro;
      }
    }
  }

  // 5. Try second segment (state/region fallback, e.g. "Cedar Falls, Iowa" -> "iowa" -> des_moines_ia)
  if (commaParts.length >= 2) {
    const regionHit = ALIAS_INDEX.get(commaParts[1]);
    if (regionHit) return regionHit;
  }

  return null;
}

/**
 * Return up to `maxFeeds` (default 3) curated local RSS feeds for a city/state string.
 */
export function lookupLocalOutlets(cityOrRegion: string, maxFeeds = 3): LocalOutletFeed[] {
  const metro = lookupLocalMetro(cityOrRegion);
  if (!metro) return [];
  const cap = Math.max(1, Math.min(4, maxFeeds));
  return metro.feeds.slice(0, cap);
}
