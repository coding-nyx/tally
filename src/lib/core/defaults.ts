export type DefaultCategory = { id: string; kind: "income" | "expense"; name: string; icon: string; color: string; keywords: string[] };
/** Built-in categories. Ids starting with `expense:`/`income:` match the original Tally ids so existing postings stay valid. */
export const DEFAULT_CATEGORIES: DefaultCategory[] = [
  { id: "expense:Housing", kind: "expense", name: "Housing", icon: "home", color: "#6b4f3a", keywords: ["rent", "maintenance", "society", "housing", "nobroker", "broker"] },
  { id: "expense:Groceries", kind: "expense", name: "Groceries", icon: "basket", color: "#3f7a4e", keywords: ["zepto", "blinkit", "bigbasket", "grofers", "dmart", "instamart", "jiomart", "grocery", "supermarket", "reliance fresh", "more retail", "nature basket", "milk", "dairy"] },
  { id: "expense:Dining", kind: "expense", name: "Dining", icon: "utensils", color: "#b5542a", keywords: ["swiggy", "zomato", "dominos", "pizza", "restaurant", "cafe", "coffee", "starbucks", "mcdonald", "kfc", "burger", "biryani", "eatsure", "eat", "food", "hotel", "dunkin", "subway", "bakery", "chai"] },
  { id: "expense:Transport", kind: "expense", name: "Transport", icon: "car", color: "#2f5f8f", keywords: ["uber", "ola", "rapido", "metro", "irctc", "redbus", "petrol", "fuel", "hpcl", "bpcl", "iocl", "indian oil", "fastag", "parking", "toll", "auto", "cab", "bmtc", "namma yatri", "yulu", "bounce"] },
  { id: "expense:Utilities", kind: "expense", name: "Utilities", icon: "zap", color: "#8a6d1f", keywords: ["bescom", "electricity", "tneb", "bsnl", "airtel", "jio", "vodafone", "vi ", "act fibernet", "broadband", "wifi", "gas", "indane", "hp gas", "water", "bbmp", "bwssb", "recharge", "postpaid", "prepaid", "tata power", "adani"] },
  { id: "expense:Health", kind: "expense", name: "Health", icon: "heart", color: "#a83a5e", keywords: ["apollo", "pharmacy", "medplus", "netmeds", "1mg", "pharmeasy", "hospital", "clinic", "doctor", "diagnostic", "lab", "medical", "dental", "practo", "cult", "gym", "fitness"] },
  { id: "expense:Subscriptions", kind: "expense", name: "Subscriptions", icon: "repeat", color: "#5a4c9a", keywords: ["netflix", "spotify", "prime video", "hotstar", "youtube", "apple.com", "icloud", "google one", "google storage", "openai", "chatgpt", "claude", "anthropic", "github", "notion", "adobe", "microsoft", "jiocinema", "sonyliv", "zee5", "audible", "kindle", "subscription"] },
  { id: "expense:Shopping", kind: "expense", name: "Shopping", icon: "shopping-bag", color: "#c2672d", keywords: ["amazon", "amzn", "amznlpa", "amazon pay", "flipkart", "myntra", "ajio", "meesho", "nykaa", "croma", "reliance digital", "decathlon", "ikea", "tata cliq", "snapdeal", "lenskart", "boat", "store", "mall", "shop"] },
  { id: "expense:Entertainment", kind: "expense", name: "Entertainment", icon: "film", color: "#7a3b8f", keywords: ["bookmyshow", "pvr", "inox", "cinema", "movie", "steam", "playstation", "xbox", "game", "concert", "event"] },
  { id: "expense:Travel", kind: "expense", name: "Travel", icon: "plane", color: "#1f7a8c", keywords: ["makemytrip", "goibibo", "cleartrip", "indigo", "air india", "vistara", "akasa", "spicejet", "airbnb", "oyo", "booking.com", "agoda", "yatra", "ixigo", "trip", "flight", "airline", "resort"] },
  { id: "expense:Education", kind: "expense", name: "Education", icon: "book", color: "#2e6b5e", keywords: ["udemy", "coursera", "byju", "unacademy", "school", "college", "tuition", "course", "books", "exam", "fees"] },
  { id: "expense:Insurance", kind: "expense", name: "Insurance", icon: "shield", color: "#4a5d73", keywords: ["lic", "hdfc life", "icici pru", "max life", "star health", "niva", "acko", "digit", "policybazaar", "insurance", "premium", "term plan"] },
  { id: "expense:Fees", kind: "expense", name: "Fees & charges", icon: "receipt", color: "#7d7467", keywords: ["charges", "charge", "fee", "gst", "annual fee", "late fee", "penalty", "sms chg", "amb chg", "convenience", "surcharge", "markup"] },
  { id: "expense:Interest", kind: "expense", name: "Interest paid", icon: "percent", color: "#8c3b3b", keywords: ["interest", "finance charge"] },
  { id: "expense:Taxes", kind: "expense", name: "Taxes", icon: "landmark", color: "#5c5c5c", keywords: ["income tax", "tds", "advance tax", "self assessment", "property tax", "tax"] },
  { id: "expense:Gifts", kind: "expense", name: "Gifts & donations", icon: "gift", color: "#b04a7f", keywords: ["gift", "donation", "charity", "temple", "church", "mosque", "ngo", "give"] },
  { id: "expense:Family", kind: "expense", name: "Family & home", icon: "users", color: "#6a7f3a", keywords: ["mom", "dad", "amma", "appa", "family", "kids", "baby", "maid", "cook", "urban company", "house help"] },
  { id: "expense:Personal", kind: "expense", name: "Personal", icon: "user", color: "#8a7f6a", keywords: ["salon", "spa", "barber", "haircut", "grooming"] },
  { id: "expense:Uncategorised", kind: "expense", name: "Uncategorised", icon: "circle-help", color: "#9a9a9a", keywords: [] },
  { id: "income:Pay", kind: "income", name: "Salary", icon: "briefcase", color: "#1a6240", keywords: ["salary", "sal ", "payroll", "wages", "zoho", "infosys", "tcs", "wipro", "neft cr", "stipend"] },
  { id: "income:Freelance", kind: "income", name: "Freelance & business", icon: "laptop", color: "#2b7a5a", keywords: ["upwork", "fiverr", "invoice", "consulting", "freelance", "stripe", "paypal", "razorpay"] },
  { id: "income:Interest", kind: "income", name: "Interest & dividends", icon: "trending-up", color: "#2f6f8f", keywords: ["interest", "int.pd", "int pd", "dividend", "div ", "fd int", "sb int", "credit interest"] },
  { id: "income:Refunds", kind: "income", name: "Refunds & cashback", icon: "rotate-ccw", color: "#5f7a2e", keywords: ["refund", "cashback", "reversal", "rev ", "chargeback", "reward"] },
  { id: "income:Gifts", kind: "income", name: "Gifts received", icon: "gift", color: "#9a5a8a", keywords: ["gift"] },
  { id: "income:Other", kind: "income", name: "Other income", icon: "plus-circle", color: "#6a7a8a", keywords: [] },
];
export const UNCATEGORISED_EXPENSE = "expense:Uncategorised";
export const OTHER_INCOME = "income:Other";
export const UNCATEGORISED_CATEGORY_IDS = [UNCATEGORISED_EXPENSE, OTHER_INCOME] as const;
export const SALARY_INCOME = "income:Pay";
export const INTEREST_EXPENSE = "expense:Interest";
export const FEES_EXPENSE = "expense:Fees";
export const REFUND_INCOME = "income:Refunds";
