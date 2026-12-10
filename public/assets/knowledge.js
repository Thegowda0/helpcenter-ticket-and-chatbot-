(() => {
 "use strict";
 const $=id=>document.getElementById(id);
 const homeFaqSection=$("kbFaqSection");
 const homeFaqParent=homeFaqSection?.parentNode||null;
 const homeFaqNext=homeFaqSection?.nextSibling||null;
 const DEFAULT_DISPLAY_SETTINGS={faqPosition:"bottom",showBreadcrumbs:true,showFaqs:true,showRelated:true,showToc:true,showHelpful:true,showReadingTime:true,showViewCount:true,showShare:true,showPrint:true,searchResultsPerPage:12};
 const state={categories:[],articles:[],currentArticle:null,faqs:[],analyticsKey:null,analyticsDate:null,searchSuggestedQuery:"",searchResults:{total:0,page:1,perPage:0,totalPages:0},displaySettings:{...DEFAULT_DISPLAY_SETTINGS}};
 const esc=value=>String(value??"").replace(/[&<>"']/g,char=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char]));
 async function api(path,options={}){
  const response=await fetch(path,{method:options.method||"GET",headers:{"Accept":"application/json",...(options.body?{"Content-Type":"application/json"}:{})},body:options.body,credentials:"omit",cache:"no-store"});
  const body=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(body.message||"Help articles could not be loaded.");
  return body.data;
 }
 async function loadWorkspaceBranding(){
  try{
   const profile=await api("/v1/public/workspace-profile");
   const name=typeof profile.organizationName==="string"&&profile.organizationName.trim()?profile.organizationName.trim():"Help Center";
   const brand=$("kbBrandName"),hero=$("kbHeroTitle");
   if(brand)brand.textContent=name;
   if(hero)hero.textContent=name;
   const footer=$("kbFooterCopyright");
   if(footer)footer.textContent="© "+new Date().getFullYear()+" · "+name;
   document.title=name+" · Help Center";
  }catch(error){
   // The public reference copy remains usable when optional organization branding is unavailable.
  }
 }
 function initHeroPlaceholderTypewriter(){
  const input=$("kbSearch");if(!input)return;
  let phrases=[];
  try{phrases=JSON.parse(input.getAttribute("data-hc-placeholders")||"[]");}catch{}
  phrases=(Array.isArray(phrases)?phrases:[]).map(value=>String(value||"").trim()).filter(Boolean).slice(0,8);
  if(!phrases.length)phrases=["Search for answers..."];
  const base=phrases[0];let phraseIndex=0,charIndex=base.length,deleting=false,timer=null;
  const stop=()=>{if(timer!==null)window.clearTimeout(timer);timer=null;};
  const tick=()=>{
   if(document.activeElement===input||input.value){stop();return;}
   const phrase=phrases[phraseIndex]||base;
   if(!deleting){
    charIndex=Math.min(phrase.length,charIndex+1);input.placeholder=phrase.slice(0,charIndex);
    if(charIndex>=phrase.length){deleting=true;timer=window.setTimeout(tick,1300);return;}
   }else{
    charIndex=Math.max(0,charIndex-1);input.placeholder=phrase.slice(0,charIndex);
    if(charIndex<=0){deleting=false;phraseIndex=(phraseIndex+1)%phrases.length;timer=window.setTimeout(tick,280);return;}
   }
   timer=window.setTimeout(tick,deleting?38:72);
  };
  timer=window.setTimeout(tick,1600);
  input.addEventListener("focus",()=>{stop();input.placeholder=base;});
  input.addEventListener("input",()=>{stop();if(!input.value){phraseIndex=0;charIndex=0;deleting=false;timer=window.setTimeout(tick,500);}});
  input.addEventListener("blur",()=>{if(!input.value){charIndex=0;deleting=false;stop();timer=window.setTimeout(tick,500);}});
 }
 function setPageChrome(isHome){
  document.body.classList.toggle("hc-home-page",Boolean(isHome));
 }
 function setStatus(message){$("kbStatus").textContent=message;$("kbStatus").hidden=!message;}
 function setBreadcrumb(parts){
  const breadcrumbs=$("kbBreadcrumbs");
  if(!breadcrumbs)return;
  breadcrumbs.hidden=!state.displaySettings.showBreadcrumbs;
  if(!state.displaySettings.showBreadcrumbs)return;
  breadcrumbs.innerHTML='<a href="/knowledge.html">Help Center</a>'+parts.map((part,index)=>' <span>›</span> '+(part.href?'<a href="'+esc(part.href)+'">'+esc(part.label)+'</a>':'<span>'+esc(part.label)+'</span>')).join("");
 }
 function categoryById(id){return state.categories.find(item=>item.categoryId===id);}
 function categoryAncestors(category){
  const trail=[];
  const seen=new Set();
  let current=category;
  while(current&&!seen.has(current.categoryId)){
   seen.add(current.categoryId);
   trail.unshift(current);
   current=current.parentCategoryId?categoryById(current.parentCategoryId):null;
  }
  return trail;
 }
 function articleCategoryTrail(categories){
  if(!categories.length)return [];
  const primaryPath=categoryAncestors(categories[0]);
  const result=primaryPath.slice();
  const seen=new Set(result.map(item=>item.categoryId));
  for(const category of categories.slice(1)){
   if(!seen.has(category.categoryId)){result.push(category);seen.add(category.categoryId);}
  }
  return result;
 }
 function articleCard(article){
  const names=(article.categoryIds||[]).map(id=>categoryById(id)?.name).filter(Boolean);
  const date=article.updatedAt?new Date(article.updatedAt).toLocaleDateString(undefined,{year:"numeric",month:"short",day:"numeric"}):"";
  const tags=(article.tags||[]).map(name=>{const slug=String(name).toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"");return '<span class="kb-tag">'+esc(name)+'</span>';}).join("");
  return '<a class="kb-article-card" href="/knowledge.html?article='+encodeURIComponent(article.slug)+'"><div><strong>'+esc(article.title)+'</strong><p>'+esc(article.summary||"Read this support guide for more information.")+'</p><small>'+esc(names.join(" · ")||article.category||"Help article")+(date?" · Updated "+esc(date):"")+'</small>'+(tags?'<div class="kb-tags">'+tags+'</div>':"")+'</div><span class="kb-arrow" aria-hidden="true">›</span></a>';
 }
 function fontAwesomeClass(value,fallback="fa-folder"){
  let name=String(value||fallback).trim();
  if(!name)name=fallback;
  if(/^fa-[a-z0-9-]+$/i.test(name))return "fa-solid "+name;
  if(/^fas\s+/i.test(name))return name.replace(/^fas\s+/i,"fa-solid ");
  return name;
 }
 function categoryCard(category){
  const children=state.categories.filter(item=>item.parentCategoryId===category.categoryId);
  const articleCount=Number(category.articleCount||0);
  const icon=fontAwesomeClass(category.iconClass||category.icon,"fa-folder");
  return '<a class="hc-cat-card" href="/knowledge.html?category='+encodeURIComponent(category.slug)+'"><span class="hc-cat-card-icon"><i class="'+esc(icon)+'" aria-hidden="true"></i></span><span class="hc-cat-card-body"><h3>'+esc(category.name)+'</h3><p>'+esc(category.description||"Browse help articles in this category.")+'</p><span class="hc-cat-card-meta"><span><i class="fa-solid fa-file-lines" aria-hidden="true"></i> '+articleCount+' articles</span>'+(children.length?'<span><i class="fa-solid fa-folder-tree" aria-hidden="true"></i> '+children.length+' subcategories</span>':"")+'</span></span><i class="fa-solid fa-arrow-right hc-cat-card-arrow" aria-hidden="true"></i></a>';
 }
 function homeArticleRow(article,index,isPopular){
  const title=esc(article.title);
  const summary=esc(article.summary||"");
  const href="/knowledge.html?article="+encodeURIComponent(article.slug);
  const number=isPopular?String(index+1).padStart(2,"0"):'<i class="fa-solid fa-file-lines" aria-hidden="true"></i>';
  const meta=isPopular?'<div class="hc-popular-meta"><span><i class="fa-solid fa-eye" aria-hidden="true"></i> '+Number(article.views||0)+' views</span><span><i class="fa-regular fa-clock" aria-hidden="true"></i> '+Number(article.readingTimeMinutes||1)+' min</span></div>':"";
  return '<a href="'+href+'" class="hc-popular-item"><span class="hc-popular-num">'+number+'</span><span class="hc-popular-body"><h4>'+title+'</h4>'+(summary?'<p>'+summary+'</p>':"")+meta+'</span><i class="fa-solid fa-chevron-right hc-popular-arrow" aria-hidden="true"></i></a>';
 }
 async function loadDisplaySettings(){
  try{
   const settings=await api("/v1/public/knowledge/display-settings");
   state.displaySettings={...DEFAULT_DISPLAY_SETTINGS,...(settings||{})};
  }catch{
   state.displaySettings={...DEFAULT_DISPLAY_SETTINGS};
  }
 }
 async function loadCategories(){
  const result=await api("/v1/public/knowledge/categories");
  state.categories=Array.isArray(result.items)?result.items:[];
 }
 async function loadArticles(params={}){
  const query=new URLSearchParams();
  if(params.category)query.set("category",params.category);
  if(params.q)query.set("q",params.q);
  if(params.tag)query.set("tag",params.tag);
  if(params.page)query.set("page",String(params.page));
  const result=await api("/v1/public/knowledge/articles"+(query.size?"?"+query.toString():""));
  state.searchSuggestedQuery=params.q&&typeof result.suggestedQuery==="string"?result.suggestedQuery:"";
  state.searchResults={total:Number(result.total??(result.items||[]).length),page:Number(result.page||params.page||1),perPage:Number(result.perPage||0),totalPages:Number(result.totalPages||0)};
  return Array.isArray(result.items)?result.items:[];
 }
 async function loadFaqs(params={}){
  const query=new URLSearchParams();
  if(params.category)query.set("category",params.category);
  if(params.q)query.set("q",params.q);
  if(params.article)query.set("article",params.article);
  const result=await api("/v1/public/knowledge/faqs"+(query.size?"?"+query.toString():""));
  return Array.isArray(result.items)?result.items:[];
 }
 function renderFaqs(faqs){
  state.faqs=Array.isArray(faqs)?faqs:[];
  const section=$("kbFaqSection"),list=$("kbFaqList");
  if(!section||!list)return;
  section.hidden=!state.displaySettings.showFaqs||!state.faqs.length;
  $("kbFaqCount").textContent=state.faqs.length+" "+(state.faqs.length===1?"answer":"answers");
  list.innerHTML=state.faqs.map(faq=>'<details class="kb-faq-item"><summary>'+esc(faq.question)+'</summary><div class="kb-faq-answer kb-markdown">'+renderMarkdown(faq.answerMarkdown)+'</div>'+(faq.categoryName?'<small>'+esc(faq.categoryName)+'</small>':"")+'</details>').join("");
 }
 async function showFaqs(params={}){
  try{renderFaqs(await loadFaqs(params));}catch{renderFaqs([]);}
 }

 function renderArticleFaqs(faqs){
  const section=$("kbArticleFaqSection"),list=$("kbArticleFaqList");
  const items=Array.isArray(faqs)?faqs:[];
  if(!section||!list)return;
  section.hidden=!state.displaySettings.showFaqs||!items.length;
  list.innerHTML=items.map(faq=>'<details class="kb-faq-item"><summary>'+esc(faq.question)+'</summary><div class="kb-faq-answer kb-markdown">'+renderMarkdown(faq.answerMarkdown)+'</div></details>').join("");
 }
 function showHome(showAllCategories=false){
  if(homeFaqSection&&homeFaqParent){
   homeFaqParent.insertBefore(homeFaqSection,homeFaqNext&&homeFaqNext.parentNode===homeFaqParent?homeFaqNext:null);
  }
  setPageChrome(!showAllCategories);
  $("kbHome").hidden=false;$("kbCategoryPage").hidden=true;$("kbListing").hidden=true;$("kbArticleLayout").hidden=true;$("kbArticle").hidden=true;$("kbEmpty").hidden=true;
  $("kbFaqSection").hidden=false;
  setBreadcrumb([]);
  const topCategories=state.categories.filter(item=>!item.parentCategoryId);
  const visibleCategories=showAllCategories?topCategories:topCategories.slice(0,6);
  const categoryCount=$("kbCategoryCount");if(categoryCount)categoryCount.textContent=topCategories.length+" topics";
  $("kbCategoryGrid").innerHTML=visibleCategories.length?visibleCategories.map(categoryCard).join(""):'<p class="kb-status">Help categories are being prepared.</p>';
  const viewAll=$("kbCategoryViewAll");
  if(viewAll){viewAll.hidden=showAllCategories||topCategories.length<=6;}
  if(showAllCategories){
   $("kbPopularSection").hidden=true;
   $("kbLatestSection").hidden=true;
   $("kbFaqSection").hidden=true;
   document.querySelector(".hc-cta-section").hidden=true;
  }
 }
 async function loadHomeLists(showAllCategories=false){
  const articles=await loadArticles({});
  const latest=articles.slice().sort((a,b)=>Date.parse(b.updatedAt||b.createdAt||0)-Date.parse(a.updatedAt||a.createdAt||0)).slice(0,10);
  $("kbLatestList").innerHTML=latest.length?latest.map((item,index)=>homeArticleRow(item,index,false)).join(""):'<p class="kb-status">New help articles will appear here.</p>';
  $("kbLatestSection").hidden=showAllCategories||!latest.length;
  let popular=[];
  try{
   const result=await api("/v1/public/knowledge/popular");
   popular=Array.isArray(result.items)?result.items:[];
  }catch(error){
   console.warn("[HelpCenter popular articles]",error);
  }
  $("kbPopularList").innerHTML=popular.length?popular.map((item,index)=>homeArticleRow(item,index,true)).join(""):'';
  $("kbPopularSection").hidden=showAllCategories||!popular.length;
  $("kbPopularViewAll").hidden=showAllCategories||!popular.length;
  $("kbLatestViewAll").hidden=showAllCategories||!latest.length;
 }
 async function showCategoryPage(category,page=1){
  setPageChrome(false);
  const parent=category.parentCategoryId?state.categories.find(item=>item.categoryId===category.parentCategoryId):null;
  const childCategories=state.categories.filter(item=>item.parentCategoryId===category.categoryId&&item.status==="published");
  const parts=[];
  if(parent)parts.push({label:parent.name,href:"/knowledge.html?category="+encodeURIComponent(parent.slug)});
  parts.push({label:category.name});
  setBreadcrumb(parts);
  $("kbHome").hidden=true;$("kbCategoryPage").hidden=false;$("kbListing").hidden=true;
  $("kbArticleLayout").hidden=true;$("kbArticle").hidden=true;$("kbEmpty").hidden=true;
  $("kbFaqSection").hidden=true;
  $("kbCategoryIcon").className=fontAwesomeClass(category.iconClass,category.parentCategoryId?"fa-folder-open":"fa-folder");
  $("kbCategoryTitle").textContent=category.name;
  $("kbCategoryDescription").textContent=category.description||"";
  $("kbCategoryDescription").hidden=!category.description;
  const articleCount=Number(category.articleCount||0);
  $("kbCategoryArticleCount").textContent=String(articleCount);
  $("kbCategoryArticleLabel").textContent=articleCount===1?"article":"articles";
  $("kbCategorySubcategoryCount").textContent=String(childCategories.length);
  $("kbCategorySubcategoryLabel").textContent=childCategories.length===1?"subcategory":"subcategories";
  $("kbCategorySubcategoryMeta").hidden=!childCategories.length;
  $("kbSubcategoriesSection").hidden=!childCategories.length;
  $("kbSubcategoryGrid").innerHTML=childCategories.map(child=>{
   const icon=fontAwesomeClass(child.iconClass,"fa-folder-open");
   return '<a href="/knowledge.html?category='+encodeURIComponent(child.slug)+'" class="hc-subcat-card"><i class="'+esc(icon)+'" aria-hidden="true"></i><div><h4>'+esc(child.name)+'</h4><span>'+Number(child.articleCount||0)+' '+(Number(child.articleCount||0)===1?"article":"articles")+'</span></div><i class="fa-solid fa-arrow-right" aria-hidden="true"></i></a>';
  }).join("");
  $("kbCategoryArticleList").innerHTML='<p class="kb-status">Loading articles…</p>';
  $("kbCategoryPagination").hidden=true;
  $("kbCategoryEmpty").hidden=true;
  try{
   const result=await api("/v1/public/knowledge/categories/"+encodeURIComponent(category.slug)+"/articles?page="+encodeURIComponent(page));
   const items=Array.isArray(result.items)?result.items:[];
   $("kbCategoryListCount").textContent=Number(result.total||0)+" "+(Number(result.total||0)===1?"article":"articles");
   $("kbCategoryArticleList").innerHTML=items.map(item=>{
    const minutes=Number(item.readingTimeMinutes)||estimateReadingMinutes(item.bodyMarkdown);
    const views=Number(item.viewCount||0);
    const updated=relativeArticleDate(item.updatedAt);
    const metadata=[];
    metadata.push('<span><i class="fa-regular fa-clock" aria-hidden="true"></i> '+minutes+' min read</span>');
    if(state.displaySettings.showViewCount)metadata.push('<span><i class="fa-regular fa-eye" aria-hidden="true"></i> '+views+' views</span>');
    metadata.push('<span><i class="fa-regular fa-calendar" aria-hidden="true"></i> '+esc(updated)+'</span>');
    return '<a href="/knowledge.html?article='+encodeURIComponent(item.slug)+'" class="hc-article-row">'+
     '<span class="hc-article-row-icon"><i class="fa-solid fa-file-lines" aria-hidden="true"></i></span>'+
     '<span class="hc-article-row-body"><h3>'+esc(item.title)+'</h3>'+
     (item.summary?'<p>'+esc(item.summary)+'</p>':"")+
     (metadata.length?'<span class="hc-article-row-meta">'+metadata.join("")+'</span>':"")+'</span>'+
     '<i class="fa-solid fa-chevron-right hc-article-row-arrow" aria-hidden="true"></i></a>';
   }).join("");
   $("kbCategoryEmpty").hidden=items.length>0;
   if(Number(result.totalPages||0)>1){
    const current=Number(result.page||page),total=Number(result.totalPages||0);
    const urlFor=next=>"/knowledge.html?category="+encodeURIComponent(category.slug)+"&paged="+next;
    let pagination="";
    if(current>1)pagination+='<a href="'+urlFor(current-1)+'" rel="prev">← Previous</a>';
    pagination+='<span class="current" aria-current="page">Page '+current+' of '+total+'</span>';
    if(current<total)pagination+='<a href="'+urlFor(current+1)+'" rel="next">Next →</a>';
    $("kbCategoryPagination").innerHTML=pagination;
    $("kbCategoryPagination").hidden=false;
   }
   await showFaqs({category:category.slug});
   const faqSection=$("kbFaqSection"),categoryPage=$("kbCategoryPage");
   if(faqSection&&categoryPage?.parentNode){
    if(state.displaySettings.faqPosition==="top"){
     const articlesSection=$("kbCategoryArticleList")?.closest(".hc-section");
     categoryPage.insertBefore(faqSection,articlesSection||null);
    }else{
     categoryPage.parentNode.insertBefore(faqSection,categoryPage.nextSibling);
    }
   }
  }catch(error){
   $("kbCategoryArticleList").innerHTML="";
   $("kbCategoryListCount").textContent="Unavailable";
   $("kbCategoryEmpty").hidden=false;
   $("kbCategoryEmpty").querySelector("p").textContent=error.message||"Category articles could not be loaded.";
   renderFaqs([]);
  }
 }
 async function showArchive(kind,page=1){
  const isPopular=kind==="popular";
  const title=isPopular?"Popular Articles":"Latest Updates";
  const perPage=isPopular?20:10;
  const currentPage=Number.isInteger(page)&&page>0?Math.min(page,1000):1;
  setPageChrome(false);
  setBreadcrumb([{label:title}]);
  $("kbHome").hidden=true;
  $("kbCategoryPage").hidden=true;
  $("kbArticleLayout").hidden=true;
  $("kbArticle").hidden=true;
  $("kbListing").hidden=false;
  $("kbEmpty").hidden=true;
  $("kbFaqSection").hidden=true;
  document.querySelector(".hc-cta-section").hidden=true;
  $("kbListingEyebrow").textContent=isPopular?"POPULAR ARTICLES":"LATEST UPDATES";
  $("kbListingTitle").textContent=title;
  $("kbListingDescription").textContent=isPopular
    ?"Articles selected as popular and frequently read."
    :"Recently updated help articles.";
  $("kbListingArticles").className="hc-popular-list";
  $("kbListingArticles").innerHTML='<p class="kb-status">Loading articles…</p>';
  $("kbSearchSuggestion").hidden=true;
  $("kbArchivePagination").hidden=true;

  const endpoint=isPopular?"/v1/public/knowledge/popular":"/v1/public/knowledge/latest";
  const data=await api(endpoint+"?limit="+perPage+"&page="+currentPage);
  const items=Array.isArray(data.items)?data.items:[];
  const total=Number(data.total||0);
  const pages=Math.ceil(total/perPage);
  $("kbListingCount").textContent=total.toLocaleString()+" "+(total===1?"article":"articles");
  $("kbListingArticles").innerHTML=items.length?items.map((item,index)=>{
    const rank=String((currentPage-1)*perPage+index+1).padStart(2,"0");
    const summary=esc(item.summary||"");
    const meta=isPopular
      ?'<div class="hc-popular-meta"><span><i class="fa-solid fa-eye" aria-hidden="true"></i> '+Number(item.views||0).toLocaleString()+' views</span><span><i class="fa-regular fa-clock" aria-hidden="true"></i> '+Number(item.readingTimeMinutes||1)+' min</span></div>'
      :"";
    return '<a href="/knowledge.html?article='+encodeURIComponent(item.slug)+'" class="hc-popular-item"><span class="hc-popular-num">'+rank+'</span><span class="hc-popular-body"><h4>'+esc(item.title)+'</h4>'+(summary?'<p>'+summary+'</p>':"")+meta+'</span><i class="fa-solid fa-chevron-right hc-popular-arrow" aria-hidden="true"></i></a>';
  }).join(""):'<div class="kb-empty"><h2>No articles found</h2><p>Check back later for more help articles.</p></div>';

  if(pages>1){
    const previous=currentPage>1?'<a href="/knowledge.html?view='+kind+'&page='+(currentPage-1)+'" rel="prev">← Previous</a>':"";
    const next=currentPage<pages?'<a href="/knowledge.html?view='+kind+'&page='+(currentPage+1)+'" rel="next">Next →</a>':"";
    $("kbArchivePagination").innerHTML=previous+'<span>Page '+currentPage+' of '+pages+'</span>'+next;
    $("kbArchivePagination").hidden=false;
  }
 }
 async function showListing(categorySlug,query,tagSlug,page=1){
  setPageChrome(false);
  const category=categorySlug?state.categories.find(item=>item.slug===categorySlug):null;
  if(categorySlug&&!category){showEmpty("This category could not be found.");return;}
  const title=category?category.name:(tagSlug?"Tagged: "+tagSlug.replace(/-/g," "):(query?"Search results":"All help articles"));
  setBreadcrumb([{label:title}]);
  $("kbHome").hidden=true;$("kbCategoryPage").hidden=true;$("kbArticleLayout").hidden=true;$("kbArticle").hidden=true;$("kbListing").hidden=false;$("kbEmpty").hidden=true;
  $("kbListingEyebrow").textContent=category?"CATEGORY":tagSlug?"TAG":query?"SEARCH":"HELP ARTICLES";
  $("kbListingTitle").textContent=title;
  $("kbListingDescription").textContent=category?(category.description||"Browse articles in this category."):query?'Results for “'+query+'”':"Browse all published support guides and answers.";
  $("kbListingArticles").innerHTML='<p class="kb-status">Loading articles…</p>';
  const articles=await loadArticles({category:categorySlug,q:query,tag:tagSlug,page});
  if(query&&page===1)recordKnowledgeAnalytics("/v1/public/knowledge/search-activity",{resultCount:state.searchResults.total});
  const suggestion=$("kbSearchSuggestion");
  if(query&&state.searchSuggestedQuery){
   suggestion.innerHTML='<p>Showing the closest matches. Did you mean <a href="/knowledge.html?q='+esc(encodeURIComponent(state.searchSuggestedQuery))+'">'+esc(state.searchSuggestedQuery)+'</a>?</p>';
   suggestion.hidden=false;
  }else{
   suggestion.textContent="";
   suggestion.hidden=true;
  }
  $("kbListingCount").textContent=state.searchResults.total+" "+(state.searchResults.total===1?"article":"articles");
  $("kbListingArticles").className="kb-article-list";
  $("kbArchivePagination").hidden=true;
  if(state.searchResults.totalPages>1){
   const params=new URLSearchParams();
   if(query)params.set("q",query);
   if(categorySlug)params.set("category",categorySlug);
   if(tagSlug)params.set("tag",tagSlug);
   const pageUrl=next=>{const nextParams=new URLSearchParams(params);nextParams.set("paged",String(next));return "/knowledge.html?"+nextParams.toString();};
   const previous=page>1?'<a href="'+pageUrl(page-1)+'" rel="prev">← Previous</a>':"";
   const next=page<state.searchResults.totalPages?'<a href="'+pageUrl(page+1)+'" rel="next">Next →</a>':"";
   $("kbArchivePagination").innerHTML=previous+'<span>Page '+page+' of '+state.searchResults.totalPages+'</span>'+next;
   $("kbArchivePagination").hidden=false;
  }
  $("kbListingArticles").innerHTML=articles.length?articles.map(articleCard).join(""):'<div class="kb-empty"><h2>No articles found</h2><p>Try a different search or browse another category.</p></div>';
  if(categorySlug||query)await showFaqs({category:categorySlug,q:query});else renderFaqs([]);
 }
 function inlineMarkdown(text){
  let out=esc(text);
  out=out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,(_,label,url)=>'<a href="'+url.replace(/&amp;/g,"&")+'" target="_blank" rel="noopener noreferrer">'+label+'</a>');
  out=out.replace(/`([^`]+)`/g,"<code>$1</code>");
  out=out.replace(/\*\*([^*]+)\*\*/g,"<strong>$1</strong>");
  out=out.replace(/\*([^*]+)\*/g,"<em>$1</em>");
  out=out.replace(/~~([^~]+)~~/g,"<del>$1</del>");
  return out;
 }
 function renderMarkdown(markdown){
  const lines=String(markdown||"").replace(/\r/g,"").split("\n");let html="",paragraph=[],list=null,code=false,codeLines=[];
  const flushParagraph=()=>{if(paragraph.length){html+="<p>"+paragraph.map(inlineMarkdown).join("<br>")+"</p>";paragraph=[];}};
  const flushList=()=>{if(list){html+="</"+list+">";list=null;}};
  for(const line of lines){
   if(line.trim().startsWith("```")){
    flushParagraph();flushList();
    if(code){html+="<pre><code>"+esc(codeLines.join("\n"))+"</code></pre>";codeLines=[];code=false;}else code=true;
    continue;
   }
   if(code){codeLines.push(line);continue;}
   if(!line.trim()){flushParagraph();flushList();continue;}
   const heading=/^(#{1,3})\s+(.+)$/.exec(line);
   if(heading){flushParagraph();flushList();const level=heading[1].length;html+="<h"+level+">"+inlineMarkdown(heading[2])+"</h"+level+">";continue;}
   const quote=/^>\s?(.*)$/.exec(line);
   if(quote){flushParagraph();flushList();html+="<blockquote>"+inlineMarkdown(quote[1])+"</blockquote>";continue;}
   const unordered=/^\s*[-*+]\s+(.+)$/.exec(line),ordered=/^\s*\d+[.)]\s+(.+)$/.exec(line);
   if(unordered||ordered){flushParagraph();const kind=unordered?"ul":"ol";if(list!==kind){flushList();list=kind;html+="<"+kind+">";}html+="<li>"+inlineMarkdown((unordered||ordered)[1])+"</li>";continue;}
   flushList();paragraph.push(line);
  }
  flushParagraph();flushList();
  if(code)html+="<pre><code>"+esc(codeLines.join("\n"))+"</code></pre>";
  return html||"<p>This article has no content yet.</p>";
 }
 let pendingFeedbackVote=null;
 function feedbackVisitorKey(){
  const storageKey="hc-kb-feedback-visitor-v1";
  try{
   let key=localStorage.getItem(storageKey);
   if(!key){key=crypto.randomUUID();localStorage.setItem(storageKey,key);}
   return key;
  }catch{
   if(!state.feedbackVisitorKey)state.feedbackVisitorKey=crypto.randomUUID();
   return state.feedbackVisitorKey;
  }
 }
 function analyticsVisitorKey(){
  const today=new Date().toISOString().slice(0,10);
  try{
   const saved=JSON.parse(localStorage.getItem("hc-kb-analytics-visitor-v1")||"null");
   if(saved&&saved.day===today&&typeof saved.key==="string"&&saved.key.length>=16)return saved.key;
   const key=crypto.randomUUID();
   localStorage.setItem("hc-kb-analytics-visitor-v1",JSON.stringify({day:today,key}));
   return key;
  }catch{
   if(state.analyticsDate!==today||!state.analyticsKey){
    state.analyticsDate=today;state.analyticsKey=crypto.randomUUID();
   }
   return state.analyticsKey;
  }
 }
 function recordKnowledgeAnalytics(path,payload){
  const body=JSON.stringify({visitorKey:analyticsVisitorKey(),...payload});
  void api(path,{method:"POST",body}).catch(()=>{});
 }
 function relativeArticleDate(value){
  if(!value)return "recently";
  const timestamp=Date.parse(value);
  if(!Number.isFinite(timestamp))return "recently";
  const days=Math.floor((Date.now()-timestamp)/86400000);
  if(days<=0)return "today";
  if(days===1)return "yesterday";
  if(days<7)return days+" days ago";
  return new Date(timestamp).toLocaleDateString(undefined,{month:"short",day:"numeric",year:"numeric"});
 }
 function estimateReadingMinutes(markdown){
  const words=String(markdown||"").trim().split(/\s+/).filter(Boolean).length;
  return Math.max(1,Math.ceil(words/200));
 }
 function renderArticleToc(){
  const content=$("kbArticleBody"),wrap=$("kbToc"),list=$("kbTocList"),toggle=$("kbTocToggle");
  if(!content||!wrap||!list)return;
  list.innerHTML="";
  const headings=Array.from(content.querySelectorAll("h2,h3,h4"));
  wrap.hidden=!state.displaySettings.showToc||headings.length<2;
  wrap.classList.remove("open");
  if(toggle)toggle.setAttribute("aria-expanded","false");
  if(headings.length<2)return;
  const minLevel=Math.min(...headings.map(node=>Number(node.tagName.substring(1))));
  headings.forEach((heading,index)=>{
   const id=heading.id||"hc-article-heading-"+index;
   heading.id=id;
   const level=Math.min(3,Number(heading.tagName.substring(1))-minLevel+1);
   const item=document.createElement("li");
   item.className="hc-toc-item lvl-"+level;
   const link=document.createElement("a");
   link.href="#"+id;
   link.className="lvl-"+level;
   link.setAttribute("aria-level",String(level));
   link.textContent=heading.textContent.replace(/\s+/g," ").trim();
   link.addEventListener("click",event=>{
    event.preventDefault();
    const top=heading.getBoundingClientRect().top+window.pageYOffset-100;
    window.scrollTo({top,behavior:"smooth"});
    list.querySelectorAll("a").forEach(node=>node.classList.remove("active"));
    link.classList.add("active");
   });
   item.appendChild(link);list.appendChild(item);
  });
 }
 function renderSidebarArticle(article){
  const minutes=Number(article.readingTimeMinutes)||estimateReadingMinutes(article.bodyMarkdown);
  const views=Number(article.viewCount??article.views);
  return '<a class="hc-sidebar-card" href="/knowledge.html?article='+encodeURIComponent(article.slug)+'">'+
   '<span class="hc-sidebar-card-icon"><i class="fa-solid fa-file-lines" aria-hidden="true"></i></span>'+
   '<span class="hc-sidebar-card-body"><span class="hc-sidebar-card-title">'+esc(article.title)+'</span>'+
   '<span class="hc-sidebar-card-meta"><span><i class="fa-regular fa-clock" aria-hidden="true"></i> '+minutes+' min</span>'+
   (Number.isFinite(views)&&views>0?'<span><i class="fa-regular fa-eye" aria-hidden="true"></i> '+views+'</span>':"")+
   '</span></span><i class="fa-solid fa-chevron-right hc-sidebar-card-arrow" aria-hidden="true"></i></a>';
 }
 function renderSidebarCategory(category){
  return '<a class="hc-sidebar-card hc-sidebar-card-cat" href="/knowledge.html?category='+encodeURIComponent(category.slug)+'">'+
   '<span class="hc-sidebar-card-icon hc-sidebar-cat-icon"><i class="fa-solid fa-folder" aria-hidden="true"></i></span>'+
   '<span class="hc-sidebar-card-body"><span class="hc-sidebar-card-title">'+esc(category.name)+'</span>'+
   '<span class="hc-sidebar-card-meta"><span><i class="fa-solid fa-file-lines" aria-hidden="true"></i> '+Number(category.articleCount||0)+' articles</span></span>'+
   '</span><i class="fa-solid fa-chevron-right hc-sidebar-card-arrow" aria-hidden="true"></i></a>';
 }
 function updateArticleFeedbackDisplay(summary){
  const total=Number(summary.total||0),helpful=Number(summary.helpful||0);
  const percent=total?Math.round(helpful/total*100):0;
  $("kbFeedbackSummary").textContent=total
   ?helpful+" of "+total+" found this helpful"
   :"Be the first to rate this article";
  $("kbFeedbackBarFill").style.width=percent+"%";
  $("kbFeedbackPercent").textContent=percent+"%";
 }
 async function refreshArticleFeedback(slug){
  try{
   const summary=await api("/v1/public/knowledge/articles/"+encodeURIComponent(slug)+"/feedback");
   updateArticleFeedbackDisplay(summary);
   let previous=null;
   try{previous=localStorage.getItem("hc-kb-feedback-vote:"+slug);}catch{}
   $("kbFeedbackYes").setAttribute("aria-pressed",previous==="yes"?"true":"false");
   $("kbFeedbackNo").setAttribute("aria-pressed",previous==="no"?"true":"false");
   $("kbFeedbackYes").disabled=Boolean(previous);
   $("kbFeedbackNo").disabled=Boolean(previous);
  }catch{
   $("kbFeedbackSummary").textContent="Feedback is temporarily unavailable.";
  }
 }
 async function showArticle(slug){
  setPageChrome(false);
  const article=await api("/v1/public/knowledge/articles/"+encodeURIComponent(slug));
  state.currentArticle=article;
  recordKnowledgeAnalytics("/v1/public/knowledge/articles/"+encodeURIComponent(article.slug)+"/view",{});
  const cats=(article.categoryIds||[]).map(categoryById).filter(Boolean);
  const primary=cats[0]||null;
  const crumbs=articleCategoryTrail(cats).map(category=>({
   label:category.name,
   href:"/knowledge.html?category="+encodeURIComponent(category.slug)
  }));
  crumbs.push({label:article.title});
  setBreadcrumb(crumbs);
  $("kbHome").hidden=true;$("kbListing").hidden=true;$("kbEmpty").hidden=true;
  $("kbFaqSection").hidden=true;
  $("kbArticleLayout").hidden=false;$("kbArticle").hidden=false;
  const badge=$("kbArticleBadge");
  if(primary){
   badge.hidden=false;
   badge.href="/knowledge.html?category="+encodeURIComponent(primary.slug);
   const badgeIcon=badge.querySelector("i");
   if(badgeIcon)badgeIcon.className="fa-solid fa-folder";
   $("kbArticleCategory").textContent=cats.map(item=>item.name).join(" / ")||article.category||"Help article";
  }else{
   badge.hidden=false;badge.href="/knowledge.html";
   $("kbArticleCategory").textContent=article.category||"Help article";
  }
  $("kbArticleTitle").textContent=article.title;
  const summaryNode=$("kbArticleSummary");
  const summaryText=summaryNode.querySelector("span");
  if(summaryText)summaryText.textContent=article.summary||"";
  summaryNode.hidden=!article.summary;
  const updated=relativeArticleDate(article.updatedAt);
  const minutes=Number(article.readingTimeMinutes)||estimateReadingMinutes(article.bodyMarkdown);
  const views=Number(article.viewCount||0);
  const metadata=['<span><i class="fa-solid fa-headset" aria-hidden="true"></i> Support Team</span>',
   '<time datetime="'+esc(article.updatedAt||"")+'"><i class="fa-solid fa-calendar-day" aria-hidden="true"></i> Updated '+esc(updated)+'</time>'];
  if(state.displaySettings.showReadingTime)metadata.push('<span><i class="fa-regular fa-clock" aria-hidden="true"></i> '+minutes+' min read</span>');
  if(state.displaySettings.showViewCount)metadata.push('<span><i class="fa-regular fa-eye" aria-hidden="true"></i> '+views.toLocaleString()+' views</span>');
  $("kbArticleMeta").innerHTML=metadata.join("");
  $("kbArticleTags").innerHTML=(article.tags||[]).map(name=>{
   const tagSlug=String(name).toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"");
   return '<a class="kb-tag" href="/knowledge.html?tag='+encodeURIComponent(tagSlug)+'">'+esc(name)+'</a>';
  }).join("");
  $("kbArticleTags").hidden=!(article.tags||[]).length;
  $("kbArticleBody").innerHTML=renderMarkdown(article.bodyMarkdown);
  renderArticleToc();
  $("hcHelpful").hidden=!state.displaySettings.showHelpful;
  $("kbFeedbackForm").hidden=true;
  $("kbFeedbackComment").value="";
  $("kbFeedbackForm").querySelectorAll('input[name="kbFeedbackReason"]').forEach(node=>node.checked=false);
  $("kbFeedbackStatus").textContent="";
  pendingFeedbackVote=null;
  $("kbArticleFaqSection").hidden=true;
  $("kbArticleFaqList").innerHTML="";
  $("kbRelated").hidden=true;
  $("kbBrowseCategories").hidden=true;
  const articleTools=document.querySelector("#kbArticle .hc-article-tools");
  const shareTools=document.querySelector("#kbArticle .hc-article-share-tools");
  const printButton=$("kbPrint");
  if(shareTools)shareTools.hidden=!state.displaySettings.showShare;
  if(printButton)printButton.hidden=!state.displaySettings.showPrint;
  if(articleTools)articleTools.hidden=!state.displaySettings.showShare&&!state.displaySettings.showPrint;
  document.title=(article.metaTitle||article.title)+" · HelpCenter";
  const description=article.metaDescription||article.summary||"HelpCenter support article.";
  const setMeta=(name,content,property=false)=>{
   const selector=property?'meta[property="'+name+'"]':'meta[name="'+name+'"]';
   let element=document.querySelector(selector);
   if(!element){element=document.createElement("meta");element.setAttribute(property?"property":"name",name);document.head.appendChild(element);}
   element.content=content;
  };
  setMeta("description",description);
  setMeta("robots",article.robotsMeta&&article.robotsMeta!=="inherit"?article.robotsMeta:"index,follow");
  setMeta("og:title",document.title,true);setMeta("og:description",description,true);
  let canonical=document.querySelector('link[rel="canonical"]');
  if(!canonical){canonical=document.createElement("link");canonical.rel="canonical";document.head.appendChild(canonical);}
  canonical.href=location.origin+location.pathname+"?article="+encodeURIComponent(article.slug);
  document.querySelector('script[data-kb-schema]')?.remove();
  if(article.schemaType&&article.schemaType!=="none"&&article.schemaType!=="inherit"){
   const schema=document.createElement("script");schema.type="application/ld+json";schema.dataset.kbSchema="true";
   schema.textContent=JSON.stringify({"@context":"https://schema.org","@type":article.schemaType,"headline":article.title,"description":description,"datePublished":article.publishedAt||undefined,"dateModified":article.updatedAt||undefined,"mainEntityOfPage":canonical.href});
   document.head.appendChild(schema);
  }
  const relatedCategories=state.displaySettings.showRelated?articleCategoryTrail(cats):[];
  if(relatedCategories.length){
   try{
    const relatedGroups=await Promise.all(relatedCategories.map(category=>loadArticles({category:category.slug})));
    const candidates=new Map();
    for(const group of relatedGroups){
     for(const item of group){
      if(item.articleId!==article.articleId)candidates.set(item.articleId,item);
     }
    }
    const currentIds=new Set(cats.map(category=>category.categoryId));
    const ranked=Array.from(candidates.values()).map(item=>{
     const ids=Array.isArray(item.categoryIds)?item.categoryIds:[];
     const direct=ids.filter(id=>currentIds.has(id)).length;
     const relatedPath=ids.reduce((score,id)=>{
      const category=categoryById(id);
      return score+(category&&currentIds.has(category.parentCategoryId)?1:0);
     },0);
     return {item,score:direct*3+relatedPath};
    }).sort((a,b)=>b.score-a.score||
     Date.parse(b.item.updatedAt||b.item.createdAt||0)-Date.parse(a.item.updatedAt||a.item.createdAt||0));
    const items=ranked.slice(0,5).map(entry=>entry.item);
    $("kbRelatedList").innerHTML=items.map(renderSidebarArticle).join("");
    $("kbRelated").hidden=!items.length;
   }catch(error){
    $("kbRelated").hidden=true;
   }
  }
  const otherCategories=state.categories.filter(item=>!item.parentCategoryId&&(!primary||item.categoryId!==primary.categoryId)).slice(0,6);
  $("kbSidebarCategories").innerHTML=otherCategories.map(renderSidebarCategory).join("");
  $("kbBrowseCategories").hidden=!otherCategories.length;
  if(state.displaySettings.showFaqs){
   try{
    renderArticleFaqs(await loadFaqs({article:article.slug}));
   }catch(error){
    renderArticleFaqs([]);
   }
  }else{
   renderArticleFaqs([]);
  }
  const articleFaqSection=$("kbArticleFaqSection"),articleToc=$("kbToc"),articleHelpful=$("hcHelpful");
  if(articleFaqSection&&state.displaySettings.faqPosition==="top"){
   articleFaqSection.hidden=true;
  }else if(articleFaqSection&&articleHelpful?.parentNode){
   articleFaqSection.hidden=false;
   articleHelpful.parentNode.insertBefore(articleFaqSection,articleHelpful.nextSibling);
  }
  refreshArticleFeedback(article.slug);
 }
 function showEmpty(message){
  setPageChrome(false);
  renderFaqs([]);
  $("kbHome").hidden=true;$("kbCategoryPage").hidden=true;$("kbListing").hidden=true;$("kbArticleLayout").hidden=true;$("kbArticle").hidden=true;$("kbEmpty").hidden=false;
  $("kbEmpty").querySelector("p").textContent=message||"Try another search or browse the available categories.";
 }
 function navigateKnowledgeSearch(query){
  const value=String(query||"").trim();
  location.href=value?"/knowledge.html?q="+encodeURIComponent(value):"/knowledge.html";
 }
 function bindKnowledgeSearch(inputId,formId,dropdownId){
  const input=$(inputId),form=$(formId),dropdown=$(dropdownId);
  if(!input||!form)return;
  let timer=null,requestId=0;
  const hide=()=>{
   if(dropdown){dropdown.innerHTML="";dropdown.hidden=true;}
   input.setAttribute("aria-expanded","false");
  };
  const render=(result,query)=>{
   if(!dropdown)return;
   const articles=Array.isArray(result.items)?result.items.slice(0,5):[];
   const categories=state.categories.filter(item=>
    item.name.toLowerCase().includes(query.toLowerCase())||
    String(item.description||"").toLowerCase().includes(query.toLowerCase())
   ).slice(0,3);
   let html="";
   if(categories.length){
    html+='<div class="hc-search-dropdown-group"><div class="hc-search-dropdown-label">Categories</div>';
    html+=categories.map(item=>'<a class="hc-search-dropdown-item" href="/knowledge.html?category='+encodeURIComponent(item.slug)+'"><i class="'+esc(fontAwesomeClass(item.iconClass,"fa-folder"))+'" aria-hidden="true"></i><span><strong>'+esc(item.name)+'</strong><small>'+Number(item.articleCount||0)+' articles</small></span><i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i></a>').join("");
    html+="</div>";
   }
   if(articles.length){
    html+='<div class="hc-search-dropdown-group"><div class="hc-search-dropdown-label">Articles</div>';
    html+=articles.map(item=>'<a class="hc-search-dropdown-item" href="/knowledge.html?article='+encodeURIComponent(item.slug)+'"><i class="fa-solid fa-file-lines" aria-hidden="true"></i><span><strong>'+esc(item.title)+'</strong><small>'+esc(item.summary||"Help article")+'</small></span><i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i></a>').join("");
    html+="</div>";
   }
   if(result.suggestedQuery){
    html+='<div class="hc-search-dropdown-correction">Did you mean <a href="/knowledge.html?q='+encodeURIComponent(result.suggestedQuery)+'">'+esc(result.suggestedQuery)+'</a>?</div>';
   }
   html+='<a class="hc-search-dropdown-all" href="/knowledge.html?q='+encodeURIComponent(query)+'">View all results for “'+esc(query)+'” <i class="fa-solid fa-arrow-right" aria-hidden="true"></i></a>';
   if(!categories.length&&!articles.length&&!result.suggestedQuery){
    html='<div class="hc-search-dropdown-empty">No matching articles or categories.</div>';
   }
   dropdown.innerHTML=html;
   dropdown.hidden=false;
   input.setAttribute("aria-expanded","true");
  };
  form.addEventListener("submit",event=>{
   event.preventDefault();
   navigateKnowledgeSearch(input.value);
  });
  input.addEventListener("input",()=>{
   const query=input.value.trim();
   if(timer!==null)window.clearTimeout(timer);
   const id=++requestId;
   if(query.length<2){hide();return;}
   if(dropdown){dropdown.innerHTML='<div class="hc-search-dropdown-loading">Searching…</div>';dropdown.hidden=false;}
   timer=window.setTimeout(async()=>{
    try{
     const result=await api("/v1/public/knowledge/articles?q="+encodeURIComponent(query));
     if(id!==requestId)return;
     render(result,query);
    }catch(error){
     if(id!==requestId)return;
     if(dropdown){dropdown.innerHTML='<div class="hc-search-dropdown-empty">Search is temporarily unavailable.</div>';dropdown.hidden=false;}
    }
   },220);
  });
  input.addEventListener("keydown",event=>{if(event.key==="Escape")hide();});
  input.addEventListener("blur",()=>window.setTimeout(hide,160));
  input.addEventListener("focus",()=>{if(input.value.trim().length>=2)input.dispatchEvent(new Event("input"));});
 }
 bindKnowledgeSearch("kbSearch","kbSearchForm","kbHeroSearchDropdown");
 bindKnowledgeSearch("kbHeaderSearch","kbHeaderSearchForm","kbHeaderSearchDropdown");
 $("kbBackTop").addEventListener("click",()=>window.scrollTo({top:0,behavior:"smooth"}));
 window.addEventListener("scroll",()=>{
  $("kbBackTop").classList.toggle("is-visible",window.scrollY>420);
 },{passive:true});
 $("kbShare").addEventListener("click",async()=>{
  try{
   await navigator.clipboard.writeText(location.href);
   $("kbFeedbackStatus").textContent="Article link copied.";
  }catch{
   $("kbFeedbackStatus").textContent="Could not copy this link on this device.";
  }
 });
 document.querySelectorAll("[data-kb-social]").forEach(button=>{
  button.addEventListener("click",()=>{
   const provider=button.getAttribute("data-kb-social");
   const url=encodeURIComponent(location.href),title=encodeURIComponent(document.title);
   let shareUrl="";
   if(provider==="facebook")shareUrl="https://www.facebook.com/sharer/sharer.php?u="+url;
   if(provider==="x")shareUrl="https://twitter.com/intent/tweet?url="+url+"&text="+title;
   if(provider==="linkedin")shareUrl="https://www.linkedin.com/sharing/share-offsite/?url="+url;
   if(shareUrl)window.open(shareUrl,"_blank","noopener,noreferrer,width=600,height=500");
  });
 });
 $("kbPrint").addEventListener("click",()=>window.print());
 $("kbTocToggle").addEventListener("click",()=>{
  const wrap=$("kbToc"),expanded=wrap.classList.toggle("open");
  $("kbTocToggle").setAttribute("aria-expanded",expanded?"true":"false");
 });
 async function saveArticleVote(helpful,comment=""){
  if(!state.currentArticle)return;
  const yes=$("kbFeedbackYes"),no=$("kbFeedbackNo"),submit=$("kbFeedbackSubmit");
  yes.disabled=true;no.disabled=true;if(submit)submit.disabled=true;
  try{
   const summary=await api("/v1/public/knowledge/articles/"+encodeURIComponent(state.currentArticle.slug)+"/feedback",{
    method:"POST",body:JSON.stringify({visitorKey:feedbackVisitorKey(),helpful,comment})
   });
   try{localStorage.setItem("hc-kb-feedback-vote:"+state.currentArticle.slug,helpful?"yes":"no");}catch{}
   updateArticleFeedbackDisplay(summary);
   $("kbFeedbackStatus").textContent="Thank you. Your feedback has been recorded.";
   yes.setAttribute("aria-pressed",helpful?"true":"false");
   no.setAttribute("aria-pressed",helpful?"false":"true");
   $("kbFeedbackForm").hidden=true;pendingFeedbackVote=null;
  }catch(error){
   yes.disabled=false;no.disabled=false;
   $("kbFeedbackStatus").textContent=error.message||"Your feedback could not be saved. Please try again.";
  }finally{
   if(submit)submit.disabled=false;
  }
 }
 $("kbFeedbackYes").addEventListener("click",()=>saveArticleVote(true,""));
 $("kbFeedbackNo").addEventListener("click",()=>{
  pendingFeedbackVote=false;
  $("kbFeedbackComment").value="";
  $("kbFeedbackForm").querySelectorAll('input[name="kbFeedbackReason"]').forEach(node=>node.checked=false);
  $("kbFeedbackForm").hidden=false;
  $("kbFeedbackComment").focus();
 });
 $("kbFeedbackCancel").addEventListener("click",()=>saveArticleVote(false,""));
 $("kbFeedbackForm").addEventListener("submit",event=>{
  event.preventDefault();
  const reason=$("kbFeedbackForm").querySelector('input[name="kbFeedbackReason"]:checked')?.value||"";
  const detail=$("kbFeedbackComment").value.trim();
  const comment=[reason,detail].filter(Boolean).join(": ");
  saveArticleVote(false,comment);
 });
 function initPublicAiAssistant(){
  const widget=$("hcKbAiWidget");if(!widget)return;
  const launcher=$("hcKbAiLauncher"),panel=$("hcKbAiPanel"),close=$("hcKbAiClose");
  const messages=$("hcKbAiMessages"),form=$("hcKbAiForm"),input=$("hcKbAiInput");
  const send=$("hcKbAiSend"),status=$("hcKbAiStatus");
  const visitorStorageKey="hc_public_ai_visitor_v1";
  let visitorKey="",conversationId="",lastSequence=0,pollTimer=null,opening=false,sending=false,pendingMessageId="",pendingMessageContent="";

  try{
   visitorKey=localStorage.getItem(visitorStorageKey)||"";
   if(!/^[A-Za-z0-9-]{32,128}$/.test(visitorKey)){
    visitorKey=crypto.randomUUID?crypto.randomUUID():Array.from(crypto.getRandomValues(new Uint8Array(24)),value=>value.toString(16).padStart(2,"0")).join("");
    localStorage.setItem(visitorStorageKey,visitorKey);
   }
  }catch{
   visitorKey=Array.from(crypto.getRandomValues(new Uint8Array(24)),value=>value.toString(16).padStart(2,"0")).join("");
  }

  const setStatus=value=>{status.textContent=value||"";};
  const showWelcome=()=>{
   const welcome=document.createElement("p");
   welcome.className="hc-ai-welcome";
   welcome.textContent="Hello! How can I help you today?";
   messages.replaceChildren(welcome);
  };
  const addMessage=message=>{
   const sequence=Number(message?.conversationSequence);
   if(!Number.isSafeInteger(sequence)||sequence<=lastSequence)return false;
   lastSequence=sequence;
   const row=document.createElement("div");
   row.className="hc-ai-message "+(["visitor","customer"].includes(message.senderType)?"is-user":"is-assistant");
   const bubble=document.createElement("div");
   bubble.className="hc-ai-bubble";
   bubble.textContent=String(message.content||"");
   row.appendChild(bubble);
   messages.appendChild(row);
   messages.scrollTop=messages.scrollHeight;
   return message.senderType==="assistant";
  };
  async function api(path,method,body){
   const response=await fetch(path,{
    method,
    headers:{"Accept":"application/json",...(body?{"Content-Type":"application/json"}:{})},
    body:body?JSON.stringify(body):undefined,
    credentials:"omit",
    cache:"no-store"
   });
   const result=await response.json().catch(()=>({}));
   if(!response.ok)throw new Error(result.message||"The assistant is temporarily unavailable.");
   return result.data;
  }
  async function refresh(){
   if(!conversationId)return;
   const result=await api(
    "/v1/public/ai-conversations/"+encodeURIComponent(conversationId)+"/messages?visitorKey="+encodeURIComponent(visitorKey)+"&after="+lastSequence+"&limit=50",
    "GET"
   );
   let receivedAssistant=false;
   (result.messages||[]).forEach(message=>{if(addMessage(message))receivedAssistant=true;});
   if(receivedAssistant)setStatus("");
  }
  function stopPolling(){
   if(pollTimer!==null)window.clearInterval(pollTimer);
   pollTimer=null;
  }
  function startPolling(){
   stopPolling();
   pollTimer=window.setInterval(()=>{
    if(!document.hidden&&!panel.hidden)refresh().catch(()=>{});
   },2000);
  }
  async function openAssistant(){
   panel.hidden=false;
   launcher.setAttribute("aria-expanded","true");
   if(opening)return;
   opening=true;
   setStatus("Connecting…");
   try{
    if(!conversationId){
     const conversation=await api("/v1/public/ai-conversations/current","POST",{visitorKey});
     conversationId=conversation.conversationId;
     const history=await api(
      "/v1/public/ai-conversations/"+encodeURIComponent(conversationId)+"/messages?visitorKey="+encodeURIComponent(visitorKey)+"&after=0&limit=100",
      "GET"
     );
     messages.replaceChildren();
     lastSequence=0;
     (history.messages||[]).forEach(addMessage);
     if(!lastSequence)showWelcome();
    }else{
     await refresh();
    }
    setStatus("");
    input.focus();
    startPolling();
   }catch(error){
    setStatus(error.message||"Could not connect to the assistant.");
   }finally{
    opening=false;
   }
  }
  function closeAssistant(){
   panel.hidden=true;
   launcher.setAttribute("aria-expanded","false");
   stopPolling();
  }
  launcher.addEventListener("click",()=>panel.hidden?openAssistant():closeAssistant());
  close.addEventListener("click",closeAssistant);
  form.addEventListener("submit",async event=>{
   event.preventDefault();
   const value=input.value.trim();
   if(!value||!conversationId||sending)return;
   sending=true;
   send.disabled=true;
   input.disabled=true;
   setStatus("Sending…");
   if(pendingMessageContent!==value||!pendingMessageId){pendingMessageContent=value;pendingMessageId=crypto.randomUUID?crypto.randomUUID():"visitor-"+Date.now()+"-"+Math.random().toString(36).slice(2);}
   const clientMessageId=pendingMessageId;
   try{
    const saved=await api(
     "/v1/public/ai-conversations/"+encodeURIComponent(conversationId)+"/messages",
     "POST",
     {visitorKey,content:value,clientMessageId}
    );
    addMessage({...saved,senderType:"visitor",content:value});
    pendingMessageId="";pendingMessageContent="";
    input.value="";
    setStatus("Assistant is thinking…");
    await refresh();
    startPolling();
   }catch(error){
    setStatus(error.message||"Your message could not be sent. Please try again.");
   }finally{
    sending=false;
    send.disabled=false;
    input.disabled=false;
    input.focus();
   }
  });
  input.addEventListener("keydown",event=>{
   if(event.key==="Enter"&&!event.shiftKey){
    event.preventDefault();
    form.requestSubmit();
   }
  });
  document.addEventListener("keydown",event=>{
   if(event.key==="Escape"&&!panel.hidden)closeAssistant();
  });
  document.addEventListener("visibilitychange",()=>{
   if(!document.hidden&&!panel.hidden&&conversationId)refresh().catch(()=>{});
  });
  window.addEventListener("pagehide",stopPolling);
 }

 async function init(){
  const params=new URLSearchParams(location.search);
  const article=params.get("article"),category=params.get("category"),tag=params.get("tag"),query=(params.get("q")||"").slice(0,300);
  const view=params.get("view")||"";
  const categoriesOnly=view==="categories";
  const archiveOnly=view==="popular"||view==="latest";
  if(query){$("kbSearch").value=query;$("kbHeaderSearch").value=query;}
  setPageChrome(!(article||category||query||tag||categoriesOnly||archiveOnly));
  initHeroPlaceholderTypewriter();
  initPublicAiAssistant();
  try{
   setStatus("Loading help articles…");
   await Promise.all([loadCategories(),loadWorkspaceBranding(),loadDisplaySettings()]);
   setStatus("");
   if(article)await showArticle(article);
   else if(archiveOnly)await showArchive(view,Math.max(1,Number(params.get("page")||"1")));
   else if(category&&!query&&!tag){
    const selectedCategory=state.categories.find(item=>item.slug===category);
    if(selectedCategory)await showCategoryPage(selectedCategory,Math.max(1,Number(params.get("paged")||"1")));
    else showEmpty("This category could not be found.");
   }
   else if(category||query||tag)await showListing(category,query,tag,Math.max(1,Number(params.get("paged")||"1")));
   else{
    showHome(categoriesOnly);
    await loadHomeLists(categoriesOnly);
    await showFaqs();
    if(categoriesOnly)renderFaqs([]);
   }
  }catch(error){setStatus("");showEmpty(error.message||"Help articles are temporarily unavailable.");}
 }
 init();
})();