/*
 * The app and its UI loop, and the public API.
 */
#include <u.h>
#include <libc.h>
#include <draw.h>
#include <mouse.h>
#include <keyboard.h>
#include <thread.h>
#include <fcall.h>
#include <9p.h>
#include "dx.h"
#include "ux.h"
#include "impl.h"

static void
kick(void)
{
	if(ux.uikick)
		nbsendul(ux.uikick, 1);
}

void
uxinit(char *name, char *title)
{
	char *s;

	if(!_validid(name) || strchr(name, '.') || strchr(name, '_'))
		sysfatal("libux: bad app name %q", name);
	quotefmtinstall();
	ux.name = estrdup(name);
	ux.title = estrdup(title ? title : name);
	ux.user = estrdup(getuser());
	ux.menufd = -1;
	ux.regfd = -1;
	s = getenv("uxheadless");
	ux.headless = s != nil && strcmp(s, "1") == 0;
	free(s);
	/* headless windows' IDs start after this, so a test can run several apps */
	if((s = getenv("uxwinbase")) != nil){
		ux.winbase = atoi(s);
		free(s);
	}
	ux.uikick = chancreate(sizeof(ulong), 1);
	ux.menuc = chancreate(sizeof(char*), 32);
	ux.notetail = &ux.notes;
}

enum { Akick, Amenu, Nfixed };

static void
setalt(Alt *a, Channel *c, void *v, int op)
{
	memset(a, 0, sizeof *a);
	a->c = c;
	a->v = v;
	a->op = op;
}

/*
 * The UI loop draws (layout, SVG, styled text) and runs handlers, which
 * can go deep: it gets its own stack, not threadmain's, which is 8K
 * unless the app sets mainstacksize.
 */
enum { Uistack = 64*1024 };

static void
uiloop(void)
{
	Alt *a;
	Mouse m;
	Rune r;
	char *line;
	ulong k;
	int i, n, rz, which, nw;
	Uxwin **ws;

	qlock(&uxlk);
	_register();
	_menuregister();
	qunlock(&uxlk);
	a = nil;
	ws = nil;
	for(;;){
		qlock(&uxlk);
		if(ux.rebar){
			ux.rebar = 0;
			_menuregister();
		}
		qunlock(&uxlk);
		_runnotes();
		qlock(&uxlk);
		_drawdirty();
		if(ux.quit){
			qunlock(&uxlk);
			break;
		}
		nw = ux.nwin;
		a = erealloc(a, (Nfixed + 3*nw + 1)*sizeof(Alt));
		ws = erealloc(ws, (nw+1)*sizeof(Uxwin*));
		memset(a, 0, (Nfixed + 3*nw + 1)*sizeof(Alt));
		setalt(&a[Akick], ux.uikick, &k, CHANRCV);
		setalt(&a[Amenu], ux.menuc, &line, CHANRCV);
		n = Nfixed;
		for(i = 0; i < nw; i++){
			ws[i] = ux.win[i];
			if(ws[i]->mc == nil){
				setalt(&a[n++], nil, nil, CHANNOP);
				setalt(&a[n++], nil, nil, CHANNOP);
				setalt(&a[n++], nil, nil, CHANNOP);
				continue;
			}
			setalt(&a[n++], ws[i]->mc->c, &m, CHANRCV);
			setalt(&a[n++], ws[i]->mc->resizec, &rz, CHANRCV);
			setalt(&a[n++], ws[i]->kc->c, &r, CHANRCV);
		}
		a[n].op = CHANEND;
		qunlock(&uxlk);

		which = alt(a);

		qlock(&uxlk);
		switch(which){
		case Akick:
			break;
		case Amenu:
			_barevent(line);
			free(line);
			break;
		default:
			i = (which - Nfixed) / 3;
			if(i >= nw || ws[i]->dead)
				break;
			switch((which - Nfixed) % 3){
			case 0:
				_wininput(ws[i], &m);
				break;
			case 1:
				_winresize(ws[i]);
				break;
			case 2:
				_winkey(ws[i], r);
				break;
			}
		}
		qunlock(&uxlk);
	}
	free(a);
	free(ws);
}

static void
uithread(void *v)
{
	threadsetname("uxui");
	uiloop();
	sendul(v, 0);
}

void
uxmain(void)
{
	Channel *c;

	c = chancreate(sizeof(ulong), 0);
	threadcreate(uithread, c, Uistack);
	recvul(c);
	chanfree(c);
}

void
uxquit(void)
{
	qlock(&uxlk);
	ux.quit = 1;
	qunlock(&uxlk);
	kick();
}

void
uxapphandler(Uxfn *fn, void *arg)
{
	qlock(&uxlk);
	ux.fn = fn;
	ux.arg = arg;
	qunlock(&uxlk);
}

char*
uxappid(void)
{
	char *s;

	qlock(&uxlk);
	s = ux.id ? estrdup(ux.id) : smprint("%s-%d", ux.name, getpid());
	qunlock(&uxlk);
	return s;
}

void
uxsettitle(char *t)
{
	qlock(&uxlk);
	free(ux.title);
	ux.title = estrdup(t);
	if(ux.menufd >= 0)
		{
		char *q = _quote(t);
		fprint(ux.menufd, "title %s\n", q);
		free(q);
	}
	qunlock(&uxlk);
}

/* windows */

Uxwin*
uxwindow(char *kind, char *title, Rectangle r)
{
	Uxwin *w;

	qlock(&uxlk);
	w = _newwin(kind ? kind : "window", title, r);
	qunlock(&uxlk);
	kick();
	return w;
}

Uxwin*
uxdialog(char *title, Rectangle r)
{
	Uxwin *w;

	qlock(&uxlk);
	w = _newwin("dialog", title, r);
	_winstate(w, w->state | Wmodal);
	_front(w);
	qunlock(&uxlk);
	kick();
	return w;
}

void
uxwinhandler(Uxwin *w, Uxfn *fn, void *arg)
{
	qlock(&uxlk);
	w->fn = fn;
	w->arg = arg;
	qunlock(&uxlk);
}

void
uxwinsettitle(Uxwin *w, char *t)
{
	int fd;

	qlock(&uxlk);
	free(w->title);
	w->title = estrdup(t);
	if(!w->dead){
		if(w->main && w->img){
			fd = open("/dev/label", OWRITE|OTRUNC);
			if(fd >= 0){
				fprint(fd, "%s", t);
				close(fd);
			}
		}
	}
	qunlock(&uxlk);
}

void
uxwinclose(Uxwin *w)
{
	qlock(&uxlk);
	if(!w->dead)
		_delwin(w);
	qunlock(&uxlk);
	kick();
}

void
uxwinfront(Uxwin *w)
{
	qlock(&uxlk);
	if(!w->dead)
		_front(w);
	qunlock(&uxlk);
	kick();
}

int
uxwinid(Uxwin *w)
{
	return w->winid;
}

Rectangle
uxwinrect(Uxwin *w)
{
	Rectangle r;

	qlock(&uxlk);
	r = w->r;
	qunlock(&uxlk);
	return r;
}

Point
uxwinsize(Uxwin *w)
{
	Point p;

	qlock(&uxlk);
	if(w->img != nil)
		p = Pt(Dx(w->img->r), Dy(w->img->r));
	else
		p = Pt(Dx(w->r), Dy(w->r));
	qunlock(&uxlk);
	return p;
}

void
uxdefault(Uxwin *w, Uxctl *c)
{
	qlock(&uxlk);
	if(w->def)
		w->def->state &= ~Cdefault;
	w->def = c;
	if(c)
		c->state |= Cdefault;
	w->dirty = 1;
	qunlock(&uxlk);
	kick();
}

/* controls */

static Uxctl*
mk(Uxwin *w, char *id, int type, char *label, Rectangle r)
{
	Uxctl *c;

	qlock(&uxlk);
	c = _newctl(w, id, ctltypes[type], label, r);
	qunlock(&uxlk);
	kick();
	return c;
}

Uxctl*
uxbutton(Uxwin *w, char *id, char *label, Rectangle r)
{
	return mk(w, id, 0, label, r);
}

Uxctl*
uxtextfield(Uxwin *w, char *id, char *label, Rectangle r, int flags)
{
	Uxctl *c;

	c = mk(w, id, 1, label, r);
	qlock(&uxlk);
	c->state |= flags & (UXmultiline|UXsecret|UXsensitive|UXreadonly);
	if(c->state & UXsecret)
		c->state |= UXsensitive;
	qunlock(&uxlk);
	return c;
}

Uxctl*
uxcheckbox(Uxwin *w, char *id, char *label, Rectangle r)
{
	return mk(w, id, 2, label, r);
}

Uxctl*
uxlabel(Uxwin *w, char *id, char *text, Rectangle r)
{
	Uxctl *c;

	c = mk(w, id, 3, "", r);
	qlock(&uxlk);
	c->text = runesmprint("%s", text);
	c->ntext = runestrlen(c->text);
	qunlock(&uxlk);
	return c;
}

void
uxlabelstyle(Uxctl *c, int flags)
{
	qlock(&uxlk);
	c->state = (c->state & ~(UXsmall|UXright)) | (flags & (UXsmall|UXright));
	c->w->dirty = 1;
	qunlock(&uxlk);
	kick();
}

Uxctl*
uxgroup(Uxwin *w, char *id, char *label, Rectangle r)
{
	return mk(w, id, 4, label, r);
}

Uxctl*
uxlist(Uxwin *w, char *id, Rectangle r)
{
	Uxctl *c;

	c = mk(w, id, 5, "", r);
	qlock(&uxlk);
	c->sel = emalloc(1);
	qunlock(&uxlk);
	return c;
}

Uxctl*
uxiconview(Uxwin *w, char *id, Rectangle r)
{
	return mk(w, id, 6, "", r);
}

Uxctl*
uxscrollview(Uxwin *w, char *id, Rectangle r)
{
	Uxctl *c;

	c = mk(w, id, 7, "", r);
	qlock(&uxlk);
	c->extent = Rect(0, 0, Dx(r), Dy(r));
	c->bars = UXvbar;
	qunlock(&uxlk);
	return c;
}

void
uxscrollbars(Uxctl *c, int bars, int header)
{
	qlock(&uxlk);
	c->bars = bars & (UXvbar|UXhbar|UXgrowbox);
	c->header = header < 0 ? 0 : header;
	_clamporigin(c, UXui);
	c->w->dirty = 1;
	qunlock(&uxlk);
	kick();
}

Rectangle
uxscrollport(Uxctl *c)
{
	Rectangle port, vb, hb, gb;

	qlock(&uxlk);
	_scrollparts(c, c->r, &port, &vb, &hb, &gb);
	qunlock(&uxlk);
	return port;
}

Uxctl*
uxfilechooser(Uxwin *w, char *id, char *dir, Rectangle r)
{
	Uxctl *c;

	c = mk(w, id, 8, "", r);
	qlock(&uxlk);
	c->dir = estrdup(dir ? dir : ".");
	cleanname(c->dir);
	c->name = estrdup("");
	_chooserload(c);
	qunlock(&uxlk);
	return c;
}

void
uxdelete(Uxctl *c)
{
	Uxwin *w;
	int i;

	qlock(&uxlk);
	if(c->dead){
		qunlock(&uxlk);
		return;
	}
	w = c->w;
	for(i = 0; i < w->nctl; i++)
		if(w->ctl[i] == c){
			memmove(w->ctl+i, w->ctl+i+1, (w->nctl-i-1)*sizeof(Uxctl*));
			w->nctl--;
			break;
		}
	for(i = 0; i < w->nctl; i++)
		if(w->ctl[i]->parent == c)
			w->ctl[i]->parent = nil;
	if(w->focus == c)
		w->focus = nil;
	if(w->def == c)
		w->def = nil;
	if(w->grab == c)
		w->grab = nil;
	_delobj(c);
	w->dirty = 1;
	qunlock(&uxlk);
	kick();
}

void
uxhandler(Uxctl *c, Uxfn *fn, void *arg)
{
	qlock(&uxlk);
	c->fn = fn;
	c->arg = arg;
	qunlock(&uxlk);
}

void
uxsetparent(Uxctl *c, Uxctl *p)
{
	qlock(&uxlk);
	c->parent = p;
	c->w->dirty = 1;
	qunlock(&uxlk);
	kick();
}

void
uxsetrect(Uxctl *c, Rectangle r)
{
	char buf[64];

	qlock(&uxlk);
	if(!eqrect(r, c->r)){
		c->r = r;
		snprint(buf, sizeof buf, "%d,%d,%d,%d", r.min.x, r.min.y, r.max.x, r.max.y);
		c->w->dirty = 1;
	}
	qunlock(&uxlk);
	kick();
}

char*
uxctlid(Uxctl *c)
{
	return c->id;
}

char*
uxgetvalue(Uxctl *c)
{
	char *s;

	qlock(&uxlk);
	if(c->t == ctltypes[2])
		s = estrdup(c->check == 2 ? "mixed" : c->check ? "on" : "off");
	else if(c->t == ctltypes[8])
		s = estrdup(c->name);
	else
		s = _runestr(c->text, c->ntext);
	qunlock(&uxlk);
	return s;
}

void
uxsetvalue(Uxctl *c, char *v)
{
	qlock(&uxlk);
	if(c->t == ctltypes[2]){
		c->check = strcmp(v, "on") == 0 ? 1 : strcmp(v, "mixed") == 0 ? 2 : 0;
		c->w->dirty = 1;
	}else if(c->t == ctltypes[1] || c->t == ctltypes[3]){
		free(c->text);
		c->text = runesmprint("%s", v);
		c->ntext = runestrlen(c->text);
		if(c->q0 > c->ntext)
			c->q0 = c->ntext;
		if(c->q1 > c->ntext)
			c->q1 = c->ntext;
		c->org = 0;
		c->w->dirty = 1;
	}
	qunlock(&uxlk);
	kick();
}

void
uxsetlabel(Uxctl *c, char *l)
{
	qlock(&uxlk);
	free(c->label);
	c->label = estrdup(l);
	c->w->dirty = 1;
	qunlock(&uxlk);
	kick();
}

static void
stateevent(Uxctl *c)
{
	char *s;

	s = _ctlread(c, "state");
	s[strlen(s)-1] = 0;
	free(s);
}

void
uxenable(Uxctl *c, int on)
{
	qlock(&uxlk);
	if(on)
		c->state |= Cenabled;
	else
		c->state &= ~Cenabled;
	c->w->dirty = 1;
	stateevent(c);
	qunlock(&uxlk);
	kick();
}

void
uxshow(Uxctl *c, int on)
{
	qlock(&uxlk);
	if(on)
		c->state |= Cvisible;
	else
		c->state &= ~Cvisible;
	c->w->dirty = 1;
	stateevent(c);
	qunlock(&uxlk);
	kick();
}

void
uxfocus(Uxctl *c)
{
	qlock(&uxlk);
	_setfocus(c->w, c, UXui);
	qunlock(&uxlk);
	kick();
}

static void
freeicons(Uxctl *c)
{
	int i;

	if(c->ricons == nil)
		return;
	for(i = 0; i < c->nitems; i++)
		free(c->ricons[i]);
	free(c->ricons);
	c->ricons = nil;
}

void
uxsetitems(Uxctl *c, char **items, int n)
{
	int i;

	qlock(&uxlk);
	freeicons(c);
	for(i = 0; i < c->nitems; i++)
		free(c->items[i]);
	free(c->items);
	free(c->sel);
	c->items = emalloc((n+1)*sizeof(char*));
	for(i = 0; i < n; i++)
		c->items[i] = estrdup(items[i]);
	c->nitems = n;
	c->sel = emalloc(n+1);
	c->top = 0;
	c->w->dirty = 1;
	qunlock(&uxlk);
	kick();
}

void
uxsetcolumns(Uxctl *c, char **titles, int *widths, int n)
{
	int i;

	qlock(&uxlk);
	for(i = 0; i < c->ncols; i++)
		free(c->cols[i]);
	free(c->cols);
	free(c->colw);
	c->cols = nil;
	c->colw = nil;
	c->ncols = n > 0 ? n : 0;
	if(n > 0){
		c->cols = emalloc(n*sizeof(char*));
		c->colw = emalloc(n*sizeof(int));
		for(i = 0; i < n; i++){
			c->cols[i] = estrdup(titles[i]);
			c->colw[i] = widths[i];
		}
	}
	c->w->dirty = 1;
	qunlock(&uxlk);
	kick();
}

/* after uxsetitems, which forgets them; n is at most the number of items */
void
uxsetitemicons(Uxctl *c, char **icons, int n)
{
	int i;

	qlock(&uxlk);
	freeicons(c);
	c->ricons = emalloc((c->nitems+1)*sizeof(char*));
	for(i = 0; i < n && i < c->nitems; i++)
		c->ricons[i] = icons[i] != nil ? estrdup(icons[i]) : nil;
	c->w->dirty = 1;
	qunlock(&uxlk);
	kick();
}

int
uxgetsel(Uxctl *c, int **sel)
{
	int i, n;

	qlock(&uxlk);
	*sel = emalloc((c->nitems+1)*sizeof(int));
	n = 0;
	for(i = 0; i < c->nitems; i++)
		if(c->sel[i])
			(*sel)[n++] = i;
	qunlock(&uxlk);
	return n;
}

void
uxiconadd(Uxctl *c, char *id, char *label, char *icon, Point pt)
{
	Icon *ic;

	qlock(&uxlk);
	if(!_validid(id))
		sysfatal("libux: bad icon item id %q", id);
	c->icons = erealloc(c->icons, (c->nicons+1)*sizeof(Icon));
	ic = &c->icons[c->nicons++];
	memset(ic, 0, sizeof *ic);
	ic->id = estrdup(id);
	ic->label = estrdup(label);
	ic->icon = estrdup(icon);
	ic->pt = pt;
	c->w->dirty = 1;
	qunlock(&uxlk);
	kick();
}

static void
freeicon(Icon *ic)
{
	free(ic->id);
	free(ic->label);
	free(ic->icon);
}

void
uxicondel(Uxctl *c, char *id)
{
	int i;

	qlock(&uxlk);
	for(i = 0; i < c->nicons; i++)
		if(strcmp(c->icons[i].id, id) == 0){
			freeicon(&c->icons[i]);
			memmove(c->icons+i, c->icons+i+1, (c->nicons-i-1)*sizeof(Icon));
			c->nicons--;
			c->w->dirty = 1;
			break;
		}
	qunlock(&uxlk);
	kick();
}

void
uxiconclear(Uxctl *c)
{
	int i;

	qlock(&uxlk);
	for(i = 0; i < c->nicons; i++)
		freeicon(&c->icons[i]);
	c->nicons = 0;
	c->w->dirty = 1;
	qunlock(&uxlk);
	kick();
}

void
uxiconset(Uxctl *c, char *id, char *label, char *icon, Point pt)
{
	Icon *ic;
	int i;

	qlock(&uxlk);
	for(i = 0; i < c->nicons; i++){
		ic = &c->icons[i];
		if(strcmp(ic->id, id) != 0)
			continue;
		if(label != nil){
			free(ic->label);
			ic->label = estrdup(label);
		}
		if(icon != nil){
			free(ic->icon);
			ic->icon = estrdup(icon);
		}
		ic->pt = pt;
		c->w->dirty = 1;
		break;
	}
	qunlock(&uxlk);
	kick();
}

int
uxicongetsel(Uxctl *c, char ***ids)
{
	int i, n;

	qlock(&uxlk);
	*ids = emalloc((c->nicons+1)*sizeof(char*));
	n = 0;
	for(i = 0; i < c->nicons; i++)
		if(c->icons[i].sel)
			(*ids)[n++] = estrdup(c->icons[i].id);
	qunlock(&uxlk);
	return n;
}

void
uxiconopen(Uxctl *c, char *id, int open)
{
	int i;

	qlock(&uxlk);
	for(i = 0; i < c->nicons; i++)
		if(strcmp(c->icons[i].id, id) == 0 && c->icons[i].open != (open != 0)){
			c->icons[i].open = open != 0;
			c->w->dirty = 1;
		}
	qunlock(&uxlk);
	kick();
}

void
uxiconselect(Uxctl *c, char **ids, int n)
{
	int i, j;
	char *s, *sep;
	Fmt f;

	qlock(&uxlk);
	for(i = 0; i < c->nicons; i++){
		c->icons[i].sel = 0;
		for(j = 0; j < n; j++)
			if(strcmp(c->icons[i].id, ids[j]) == 0)
				c->icons[i].sel = 1;
	}
	/* like uxsetvalue: the event for scripts, no handler call */
	fmtstrinit(&f);
	sep = "";
	for(i = 0; i < c->nicons; i++)
		if(c->icons[i].sel){
			fmtprint(&f, "%s%s", sep, c->icons[i].id);
			sep = ",";
		}
	s = fmtstrflush(&f);
	free(s);
	c->w->dirty = 1;
	qunlock(&uxlk);
	kick();
}

void
uxsetextent(Uxctl *c, Rectangle r)
{
	char buf[64];

	qlock(&uxlk);
	c->extent = r;
	snprint(buf, sizeof buf, "%d,%d,%d,%d", r.min.x, r.min.y, r.max.x, r.max.y);
	_clamporigin(c, UXui);
	c->w->dirty = 1;
	qunlock(&uxlk);
	kick();
}

void
uxsetorigin(Uxctl *c, Point p)
{
	char buf[32];

	qlock(&uxlk);
	p = _clampedorigin(c, p);
	c->origin = p;
	snprint(buf, sizeof buf, "%d,%d", p.x, p.y);
	c->w->dirty = 1;
	qunlock(&uxlk);
	kick();
}

Point
uxgetorigin(Uxctl *c)
{
	Point p;

	qlock(&uxlk);
	p = c->origin;
	qunlock(&uxlk);
	return p;
}

char*
uxchooserdir(Uxctl *c)
{
	char *s;

	qlock(&uxlk);
	s = estrdup(c->dir);
	qunlock(&uxlk);
	return s;
}

/* for the tree (tapi.c): select list items, by index, without a handler call */
void
_dxlistsel(Uxctl *c, int *idx, int n)
{
	int i;

	qlock(&uxlk);
	if(c->sel != nil){
		memset(c->sel, 0, c->nitems);
		for(i = 0; i < n; i++)
			if(idx[i] >= 0 && idx[i] < c->nitems)
				c->sel[idx[i]] = 1;
		c->w->dirty = 1;
	}
	qunlock(&uxlk);
	kick();
}

/* for the tree (tapi.c): a text field's selection */
void
_dxtextsel(Uxctl *c, int *q0, int *q1)
{
	qlock(&uxlk);
	*q0 = c->q0;
	*q1 = c->q1;
	qunlock(&uxlk);
}

/* for the tree: a list's or chooser's items, "N item" lines from 1, malloc'd */
char*
_dxitems(Uxctl *c)
{
	Fmt f;
	int i;

	fmtstrinit(&f);
	qlock(&uxlk);
	for(i = 0; i < c->nitems; i++)
		fmtprint(&f, "%s%d %s", i > 0 ? "\n" : "", i+1, c->items[i]);
	qunlock(&uxlk);
	return fmtstrflush(&f);
}
