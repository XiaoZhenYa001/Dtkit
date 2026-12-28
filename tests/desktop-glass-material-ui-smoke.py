"""Shared material input feedback and accessible fallback; headless, mocked IPC."""
import importlib.util
from io import BytesIO
import math
import re
from pathlib import Path
from PIL import Image, ImageChops
from playwright.sync_api import expect, sync_playwright

ROOT=Path(__file__).resolve().parents[1]
OUT=ROOT/'tests/artifacts/desktop-liquid-glass'
spec=importlib.util.spec_from_file_location('launcher_helpers',ROOT/'tests/desktop-launcher-ui-smoke.py')
h=importlib.util.module_from_spec(spec);spec.loader.exec_module(h)

ARTWORK_FIXTURE = r"""
(() => {
    function glyph(color) {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 32;
        const brush = canvas.getContext('2d');
        brush.strokeStyle = color;
        brush.lineWidth = 5;
        brush.lineJoin = 'round';
        brush.strokeRect(6, 6, 20, 20);
        return canvas.toDataURL('image/png');
    }
    const { invoke } = window.__TAURI__.core;
    window.__TAURI__.core.invoke = async (name, args) => {
        if (name === 'desktop_get_app_icon') return glyph('#151515');
        const result = await invoke(name, args);
        if (name === 'desktop_scan') {
            result.images[0].icon = glyph('#03ab89');
            result.others[0].icon = glyph('#f8fafb');
        }
        return result;
    };
})();
"""

def text_contrast(page, target):
    """Sample the composited surface directly beneath the text."""
    box = target.bounding_box()
    foreground = target.evaluate("node => getComputedStyle(node).color")
    target.evaluate("node => node.style.visibility = 'hidden'")
    try:
        pixel = page.screenshot(clip={'x': int(box['x'] + box['width'] / 2),
                                      'y': int(box['y'] + box['height'] / 2), 'width': 1, 'height': 1})
    finally:
        target.evaluate("node => node.style.removeProperty('visibility')")
    def luminance(rgb):
        channels = [value / 255 for value in rgb]
        linear = [v / 12.92 if v <= .04045 else ((v + .055) / 1.055) ** 2.4 for v in channels]
        return sum(v * w for v, w in zip(linear, (.2126, .7152, .0722)))
    front = luminance(map(int, re.findall(r'\d+', foreground)[:3]))
    back = luminance(Image.open(BytesIO(pixel)).convert('RGB').getpixel((0, 0)))
    return (max(front, back) + .05) / (min(front, back) + .05)

def rounded_material_pixels(browser,base):
    for scale in (1,1.5,2):
        context=browser.new_context(viewport={'width':440,'height':280},device_scale_factor=scale)
        context.add_init_script(h.MOCK_TAURI)
        page=context.new_page()
        page.goto(base+'/desktop-organizer/space.html',wait_until='networkidle')
        page.evaluate('''() => {
            document.querySelector('#launcher').style.display='none';
            document.body.style.background='repeating-conic-gradient(#f1e6dc 0 25%,#294b6e 0 50%) 0/16px 16px';
            const surface=document.createElement('div');surface.id='cornerProbe';surface.className='liquid-glass';
            Object.assign(surface.style,{position:'absolute',left:'70px',top:'50px',width:'280px',height:'160px'});
            document.body.append(surface);
        }''')
        surface=page.locator('#cornerProbe')
        for radius in (17,28):
            surface.evaluate('(node,radius)=>node.style.setProperty("--glass-radius",radius+"px")',radius)
            for fallback in (False,True):
                page.evaluate('fallback=>document.documentElement.dataset.nativeBackdrop=fallback?"unavailable":"available"',fallback)
                surface.evaluate('node=>node.style.visibility="hidden"')
                background=Image.open(BytesIO(page.screenshot())).convert('RGB')
                surface.evaluate('node=>node.style.visibility="visible"')
                page.evaluate('()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))')
                active=Image.open(BytesIO(page.screenshot())).convert('RGB')
                r=radius*scale;left=70*scale;top=50*scale;w=280*scale;hh=160*scale
                leaks=[];samples=0
                for dx in range(math.ceil(r)):
                    for dy in range(math.ceil(r)):
                        if math.hypot(r-dx-.5,r-dy-.5)<=r+2:continue
                        for x,y in ((left+dx,top+dy),(left+w-1-dx,top+dy),(left+dx,top+hh-1-dy),(left+w-1-dx,top+hh-1-dy)):
                            point=(round(x),round(y));samples+=1
                            delta=max(abs(a-b) for a,b in zip(active.getpixel(point),background.getpixel(point)))
                            if delta>2:leaks.append((point,delta))
                if leaks:
                    page.screenshot(path=str(OUT/f'corner-failure-{scale}-{radius}-{fallback}.png'))
                assert not leaks,{'scale':scale,'radius':radius,'fallback':fallback,'samples':samples,'leaks':leaks[:8]}
        context.close()
    print('PASS: whole corner exterior stays unchanged at 1x/1.5x/2x in translucent and fallback material')

def menu_glass(page):
    file = h.button(page, 'Alpha.txt')
    menu = page.locator('#fileMenu')
    bridge = page.locator('.launcher-menu-bridge')
    hits = page.locator('[data-lens-hit]')
    file.hover()
    expect(hits).to_have_count(1)
    page.wait_for_function("!!document.querySelector('.launcher-file[data-lens-hit]')?.style.getPropertyValue('--lens-x')")
    # Inspect the opening synchronously, before a fast machine can finish the animation.
    def open_at_pointer():
        return file.evaluate("""node => {
            const rect = node.getBoundingClientRect();
            node.dispatchEvent(new MouseEvent('contextmenu', {bubbles:true, cancelable:true,
                clientX:rect.left + 20, clientY:rect.top + 20}));
            return ['.launcher-menu-bridge','#fileMenu'].map(s=>document.querySelector(s).getAnimations().length);
        }""")
    assert open_at_pointer() == [1, 1]
    h.idle(page)
    expect(bridge).to_be_hidden()
    expect(menu).to_be_visible()
    assert page.locator('#spaceLensMap').get_attribute('href').startswith('data:image/png')
    assert '#spaceLens' in menu.evaluate('n=>getComputedStyle(n).backdropFilter')
    row = menu.locator('[data-action="preview"]')
    row.hover()
    expect(row).to_be_focused()
    expect(hits).to_have_count(1)
    expect(row).to_have_attribute('data-lens-hit', '')
    expect(row).to_have_css('outline-style', 'none')
    page.keyboard.press('ArrowDown')
    expect(hits).to_have_count(0)
    expect(menu.locator('[data-action="pin"]')).to_be_focused()
    expect(menu.locator('[data-action="pin"]')).to_have_css('outline-style', 'solid')
    row.hover()
    menu.locator('.menu-separator').hover()
    expect(hits).to_have_count(0)
    page.keyboard.press('Escape')
    expect(menu).to_be_hidden()
    page.emulate_media(reduced_motion='reduce')
    assert open_at_pointer() == [0, 0]
    expect(menu).to_be_visible()
    expect(bridge).to_be_hidden()
    page.keyboard.press('Escape')
    page.emulate_media(reduced_motion='no-preference')
    h.idle(page)
    print('PASS: one local highlight, refracting menu, pointer/keyboard handoff and reduced motion')

def main():
    base,close=h.local_test_url()
    OUT.mkdir(parents=True,exist_ok=True)
    try:
        with sync_playwright() as p:
            browser=p.chromium.launch(headless=True)
            rounded_material_pixels(browser,base)
            context=browser.new_context(viewport={'width':1120,'height':620})
            context.add_init_script(h.MOCK_TAURI + ARTWORK_FIXTURE)
            page=context.new_page();errors=[]
            page.on('pageerror',lambda error:errors.append(str(error)))
            page.goto(base+'/desktop-organizer/space.html',wait_until='networkidle')
            h.open_panel(page);h.idle(page)
            surface=page.locator('.launcher-material')
            card=h.card(page,'Alpha.txt')
            art=card.locator('.file-art')
            def finish_paint():
                page.evaluate('()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))')
            def glass():
                return surface.evaluate("""node=>[getComputedStyle(node).backgroundImage,
                    ...['::before','::after'].map(part=>getComputedStyle(node,part).backgroundImage)]""")
            def backdrop(color, grid, light, session):
                page.evaluate('''async ({color,grid,light,session})=>{
                    document.body.style.background=color;
                    await window.__emit('desktop-space-opened',{session,lightBackground:light,backgroundLuminance:grid});
                }''',{'color':color,'grid':grid,'light':light,'session':session})
                h.idle(page)
                finish_paint()
            for color,grid,light,session in [('#000',[0]*45,False,47),('#fff',[1]*45,True,48)]:
                backdrop(color,grid,light,session)
                ink='light' if light else 'dark'
                expect(card.locator('.file-name')).to_have_attribute('data-ink',ink)
                expect(page.locator('#spaceStatus')).to_have_attribute('data-ink',ink)
                ratios = [text_contrast(page, node) for node in (
                    card.locator('.file-name > span'), page.locator('#spaceStatus'))]
                assert min(ratios) >= 4.5, (color, ratios)
                print(f'PASS: {color} file name {ratios[0]:.1f}:1, status {ratios[1]:.1f}:1')
                for name, tone in [('Demo Tool', 'dark'), ('Archive.bin', 'pale'), ('Photo.png', None)]:
                    tile = h.card(page, name).locator('.file-art')
                    image = tile.locator('img')
                    expect(image).to_be_visible()
                    if tone:
                        expect(image).to_have_attribute('data-tone', tone)
                    else:
                        assert image.get_attribute('data-tone') is None
                    needs_support = tone == ('pale' if light else 'dark')
                    assert (tile.evaluate('n=>getComputedStyle(n).backgroundColor') != 'rgba(0, 0, 0, 0)') == needs_support
                def empty_glass():
                    return Image.open(BytesIO(page.screenshot())).convert('RGB').crop((600, 380, 740, 440))
                finish_paint()
                reference=empty_glass()
                before=glass()
                page.mouse.move(650,410)
                finish_paint()
                difference=ImageChops.difference(empty_glass(), reference)
                assert not difference.getbbox(), ('Empty glass changed under the pointer', difference.getbbox(), difference.getextrema())
                card.hover()
                expect(card.locator('.pin-button')).to_have_css('opacity', '1')
                assert card.evaluate('n=>getComputedStyle(n).backgroundColor')=='rgba(0, 0, 0, 0)'
                assert art.evaluate("n=>getComputedStyle(n,'::before').content")=='none'
                assert art.evaluate('n=>getComputedStyle(n).transform')=='none'
                page.mouse.down(); finish_paint()
                assert glass()==before
                page.mouse.up()
                page.locator('#spaceSearch').focus()
                page.screenshot(path=str(OUT/f'glass-{ink}-ink.png'))
                # Clear selection for the next hover assertion.
                page.locator('[data-filter="document"]').click()
                page.locator('[data-filter="all"]').click()
            # Place a horizontal brightness transition between the artwork and its label.
            backdrop('linear-gradient(#101010 34%, #f7f7f7 35%)',[0]*18+[1]*27,False,49)
            expect(card).to_have_attribute('data-ink','dark')
            expect(card.locator('.file-name')).to_have_attribute('data-ink','light')
            page.screenshot(path=str(OUT/'space-mixed.png'))
            backdrop('linear-gradient(90deg, #222 43%, #eee 44%)', ([0]*4+[1]*5)*5, False, 50)
            assert page.locator('.file-name[data-seam]').count() > 0
            backdrop('linear-gradient(90deg, #777, #bbb)', [(.18+.04*i) for i in range(9)]*5, False, 50)
            assert page.locator('.file-name[data-ink=dark]').count() and page.locator('.file-name[data-ink=light]').count()
            assert page.locator('.file-name[data-seam]').count() == 0
            print('PASS: static blank glass, stable icon artwork, separate artwork/caption ink on mixed desktop')
            menu_glass(page)
            # The fallback is one uniform surface: old local desktop ink must
            # not survive on top of it, even on a mixed-brightness desktop.
            page.evaluate("window.__emit('desktop-space-opened',{session:51,lightBackground:false,backgroundLuminance:Array(45).fill(.95)})")
            page.wait_for_function("!!document.querySelector('.launcher-card[data-ink=light]')")
            page.evaluate("window.__emit('desktop-space-material',{available:false})")
            expect(page.locator('html')).to_have_attribute('data-native-backdrop','unavailable')
            assert surface.evaluate('node=>getComputedStyle(node).backdropFilter')=='none'
            assert surface.evaluate('node=>getComputedStyle(node).backgroundColor').endswith('0.96)')
            expect(page.locator('#fileMenu')).to_have_css('backdrop-filter', 'none')
            page.wait_for_function("!document.querySelector('.launcher-card[data-ink]')")
            assert page.locator('.launcher-file').first.evaluate('node=>getComputedStyle(node).color')=='rgb(244, 246, 251)'
            page.evaluate("window.__emit('desktop-space-material',{available:true})")
            assert surface.evaluate('node=>getComputedStyle(node).backdropFilter')!='none'
            page.wait_for_function("!!document.querySelector('.launcher-card[data-ink=light]')")
            page.emulate_media(forced_colors='active')
            assert surface.evaluate("node=>getComputedStyle(node,'::after').display")=='none'
            assert surface.evaluate('node=>getComputedStyle(node).backdropFilter')=='none'
            assert not errors,errors
            context.close();browser.close()
            print('PASS: native blur failure has readable fallback and Windows high contrast removes decorative effects')
    finally:close()

if __name__=='__main__':main()
